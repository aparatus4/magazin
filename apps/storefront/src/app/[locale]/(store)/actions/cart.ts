"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { hasLocale } from "next-intl";
import { z } from "zod";
import { routing } from "@/i18n/routing";
import { addLineItem, removeLineItem, updateLineItem } from "@/lib/cart/mutate-cart";
import {
  CartError,
  MAX_LINE_QUANTITY,
  cartErrorKey,
  isLineItemId,
  isVariantId,
} from "@/lib/cart/policy";

/**
 * Every action here is a public POST endpoint: it validates its own input,
 * derives ownership and prices from the server cart, and returns a message key
 * rather than provider detail. The cookie is HttpOnly and SameSite=Lax, and
 * Next.js checks the request origin for Server Actions.
 */

export type CartActionState = { status: "idle" } | { status: "error"; key: string };

const addSchema = z.object({
  variantId: z.string().refine(isVariantId),
  quantity: z.coerce.number().int().min(1).max(MAX_LINE_QUANTITY),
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
  const locale = resolveLocale(formData.get("locale"));
  const parsed = addSchema.safeParse({
    variantId: formData.get("variantId"),
    quantity: formData.get("quantity"),
  });

  if (!locale || !parsed.success) {
    return { status: "error", key: "errorGeneric" };
  }

  try {
    await addLineItem(parsed.data);
  } catch (error) {
    if (error instanceof CartError) {
      return { status: "error", key: cartErrorKey(error.code) };
    }

    console.error("[cart] Add to cart failed.", error instanceof Error ? error.name : "unknown");
    return { status: "error", key: "errorGeneric" };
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
