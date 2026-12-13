"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { hasLocale } from "next-intl";
import { z } from "zod";
import { routing } from "@/i18n/routing";
import { readAnalyticsState } from "@/lib/analytics/consent";
import { sendAnalyticsEvent } from "@/lib/analytics/server";
import { addLineItem, removeLineItem, updateLineItem } from "@/lib/cart/mutate-cart";
import {
  CartError,
  MAX_LINE_QUANTITY,
  cartErrorKey,
  isLineItemId,
  isVariantId,
} from "@/lib/cart/policy";
import { IDEMPOTENCY_FIELD, MutationRejectedError, mutationErrorKey } from "@/lib/security/policy";
import { claimRequestKey, guardMutation, releaseRequestKey } from "@/lib/security/request";

/**
 * Every action here is a public POST endpoint: it validates its own input,
 * derives ownership and prices from the server cart, and returns a message key
 * rather than provider detail. The cookie is HttpOnly and SameSite=Lax, and
 * `guardMutation` requires a verifiable same-origin request and applies the
 * per-identity rate limit before anything else runs.
 */

export type CartActionState = { status: "idle" } | { status: "error"; key: string };

const addSchema = z.object({
  variantId: z.string().refine(isVariantId),
  quantity: z.coerce.number().int().min(1).max(MAX_LINE_QUANTITY),
  // The slug of the product page the form was on — public catalogue vocabulary,
  // used only for the funnel's `add_to_cart` step. Optional: the action must not
  // depend on the browser remembering to send it.
  productHandle: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]{1,120}$/i)
    .optional(),
});

const lineSchema = z.object({
  lineItemId: z.string().refine(isLineItemId),
  intent: z.enum(["increase", "decrease", "remove"]),
});

const resolveLocale = (value: FormDataEntryValue | null) =>
  hasLocale(routing.locales, value) ? value : null;

export async function addToCartAction(
  _previousState: CartActionState,
  formData: FormData,
): Promise<CartActionState> {
  try {
    await guardMutation("cart:add");
  } catch (error) {
    return { status: "error", key: mutationErrorKey(error) ?? "errorGeneric" };
  }

  const locale = resolveLocale(formData.get("locale"));
  const parsed = addSchema.safeParse({
    variantId: formData.get("variantId"),
    quantity: formData.get("quantity"),
    productHandle: formData.get("productHandle") || undefined,
  });

  if (!locale || !parsed.success) {
    return { status: "error", key: "errorGeneric" };
  }

  // A double submit or a retried action response carries the same key; the
  // mutation must not run twice. The replay still lands on the cart page.
  if ((await claimRequestKey(formData.get(IDEMPOTENCY_FIELD))) === "replayed") {
    revalidatePath(`/${locale}/cart`);
    redirect(`/${locale}/cart`);
  }

  try {
    await addLineItem(parsed.data);
  } catch (error) {
    // The add did not happen, so the key must not block a retry from the same
    // form. (A replay that was refused above never reaches this path.)
    await releaseRequestKey(formData.get(IDEMPOTENCY_FIELD));

    if (error instanceof CartError) {
      return { status: "error", key: cartErrorKey(error.code) };
    }

    console.error("[cart] Add to cart failed.", error instanceof Error ? error.name : "unknown");
    return { status: "error", key: "errorGeneric" };
  }

  // The funnel's `add_to_cart` step (§9.5): emitted here because this action
  // redirects, and the only place that knows the line item really landed is the
  // server. `after` runs once the response is sent, and the sender never throws,
  // so a collector outage cannot turn a successful add into an error page.
  const analytics = readAnalyticsState(
    (await cookies()).getAll().map((cookie) => `${cookie.name}=${cookie.value}`).join("; "),
  );
  if (analytics.consent === "granted" && analytics.id) {
    const analyticsId = analytics.id;
    const productHandle = parsed.data.productHandle;
    after(() =>
      sendAnalyticsEvent({
        name: "add_to_cart",
        id: analyticsId,
        data: {
          ...(productHandle ? { product_handle: productHandle } : {}),
          quantity: parsed.data.quantity,
        },
      }),
    );
  }

  revalidatePath(`/${locale}/cart`);
  redirect(`/${locale}/cart`);
}

/**
 * Quantity and remove controls post here without JavaScript. The intent is
 * applied to the server cart, so the form never carries a price or a target
 * quantity.
 */
export async function updateCartLineAction(formData: FormData): Promise<void> {
  const locale = resolveLocale(formData.get("locale")) ?? "ro";

  try {
    await guardMutation("cart:update");
  } catch (error) {
    if (!(error instanceof MutationRejectedError)) throw error;
    redirect(`/${locale}/cart?cart=${error.code}`);
  }

  const parsed = lineSchema.safeParse({
    lineItemId: formData.get("lineItemId"),
    intent: formData.get("intent"),
  });

  if (!parsed.success) {
    redirect(`/${locale}/cart?cart=invalid_input`);
  }

  const { lineItemId, intent } = parsed.data;

  try {
    if (intent === "remove") {
      await removeLineItem(lineItemId);
    } else {
      await updateLineItem(lineItemId, intent);
    }
  } catch (error) {
    if (!(error instanceof CartError)) {
      console.error(
        "[cart] Line update failed.",
        error instanceof Error ? error.name : "unknown",
      );
      redirect(`/${locale}/cart?cart=cart_failed`);
    }

    redirect(`/${locale}/cart?cart=${error.code}`);
  }

  revalidatePath(`/${locale}/cart`);
  redirect(`/${locale}/cart`);
}
