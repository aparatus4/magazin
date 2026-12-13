"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { hasLocale } from "next-intl";
import { routing } from "@/i18n/routing";
import { readAnalyticsState } from "@/lib/analytics/consent";
import { CartError } from "@/lib/cart/policy";
import {
  CHECKOUT_FOCUS_KEY,
  CHECKOUT_QUERY_KEY,
  CheckoutAddressSchema,
  CheckoutError,
  checkoutErrorKey,
  type CheckoutFocusStep,
  isPaymentProviderId,
  isShippingOptionId,
} from "@/lib/checkout/policy";
import { completeCheckout, startCardPayment } from "@/lib/checkout/payment";
import { saveCheckoutAddress } from "@/lib/checkout/save-address";
import { selectCheckoutShippingOption } from "@/lib/checkout/shipping";
import { MutationRejectedError, mutationErrorKey } from "@/lib/security/policy";
import { guardMutation } from "@/lib/security/request";

/**
 * Checkout Server Actions. Each one is a public POST endpoint: it parses its
 * own form, re-derives the cart and its prices from the server, and returns a
 * message key rather than provider or validation detail. `guardMutation`
 * requires a verifiable same-origin request and applies the per-identity rate
 * limit before any cart read or provider call; the cart cookie is HttpOnly.
 */

const resolveLocale = (value: FormDataEntryValue | null) =>
  hasLocale(routing.locales, value) ? value : null;

const field = (formData: FormData, name: string): string | undefined => {
  const value = formData.get(name);
  return typeof value === "string" ? value : undefined;
};

const backToCheckout = (
  locale: string,
  code?: string,
  focus?: CheckoutFocusStep,
) => {
  const params = new URLSearchParams();
  if (code) params.set(CHECKOUT_QUERY_KEY, code);
  if (focus) params.set(CHECKOUT_FOCUS_KEY, focus);
  const query = params.toString();
  return `/${locale}/checkout${query ? `?${query}` : ""}`;
};

const failureCode = (error: unknown): string => {
  if (error instanceof CheckoutError) return error.code;
  if (error instanceof CartError) return error.code;
  return "checkout_failed";
};

export async function saveCheckoutAddressAction(formData: FormData): Promise<void> {
  const locale = resolveLocale(formData.get("locale")) ?? "ro";

  try {
    await guardMutation("checkout:address");
  } catch (error) {
    if (!(error instanceof MutationRejectedError)) throw error;
    redirect(backToCheckout(locale, error.code));
  }

  const parsed = CheckoutAddressSchema.safeParse({
    firstName: field(formData, "firstName"),
    lastName: field(formData, "lastName"),
    email: field(formData, "email"),
    phone: field(formData, "phone"),
    address1: field(formData, "address1"),
    address2: field(formData, "address2"),
    city: field(formData, "city"),
    province: field(formData, "province"),
    postalCode: field(formData, "postalCode"),
    // The country is not read from the form: Romania is the only launch market.
    countryCode: "ro",
  });

  if (!parsed.success) {
    redirect(backToCheckout(locale, "invalid_address"));
  }

  try {
    // The anonymous funnel id rides the cart into the order, so the purchase
    // event can still be attributed to this visitor (§9.5). Absent without
    // consent, which is the default.
    const cookieHeader = (await cookies())
      .getAll()
      .map((cookie) => `${cookie.name}=${cookie.value}`)
      .join("; ");
    const analytics = readAnalyticsState(cookieHeader);

    await saveCheckoutAddress(parsed.data, {
      analyticsId: analytics.consent === "granted" ? analytics.id : null,
    });
  } catch (error) {
    if (!(error instanceof CheckoutError) && !(error instanceof CartError)) {
      console.error(
        "[checkout] Address save failed.",
        error instanceof Error ? error.name : "unknown",
      );
    }
    redirect(backToCheckout(locale, failureCode(error)));
  }

  revalidatePath(`/${locale}/checkout`);
  // The step change re-renders the same URL. The query parameter names the
  // step that just unlocked so the page can move focus to it — a soft
  // navigation leaves the reader's focus on the submit button otherwise.
  redirect(backToCheckout(locale, undefined, "shipping"));
}

export async function selectShippingOptionAction(formData: FormData): Promise<void> {
  const locale = resolveLocale(formData.get("locale")) ?? "ro";

  try {
    await guardMutation("checkout:shipping");
  } catch (error) {
    if (!(error instanceof MutationRejectedError)) throw error;
    redirect(backToCheckout(locale, error.code));
  }

  const optionId = field(formData, "optionId");

  if (!isShippingOptionId(optionId)) {
    redirect(backToCheckout(locale, "invalid_shipping_option"));
  }

  try {
    await selectCheckoutShippingOption(optionId);
  } catch (error) {
    if (!(error instanceof CheckoutError) && !(error instanceof CartError)) {
      console.error(
        "[checkout] Shipping selection failed.",
        error instanceof Error ? error.name : "unknown",
      );
    }
    redirect(backToCheckout(locale, failureCode(error)));
  }

  revalidatePath(`/${locale}/checkout`);
  redirect(backToCheckout(locale, undefined, "payment"));
}

export type StartPaymentState =
  | { status: "ready"; clientSecret: string }
  | { status: "error"; key: string };

/**
 * Creates or reuses the Medusa Payment Session for the card provider and hands
 * the Stripe client secret to the browser. The amount and provider eligibility
 * are decided server-side; only the secret crosses the wire.
 */
export async function startCardPaymentAction(
  providerId: string,
  locale: string,
): Promise<StartPaymentState> {
  if (!hasLocale(routing.locales, locale) || !isPaymentProviderId(providerId)) {
    return { status: "error", key: "errorPayment" };
  }

  try {
    await guardMutation("checkout:payment");
  } catch (error) {
    return { status: "error", key: mutationErrorKey(error) ?? "errorPayment" };
  }

  try {
    const session = await startCardPayment(providerId);
    return { status: "ready", clientSecret: session.clientSecret };
  } catch (error) {
    if (!(error instanceof CheckoutError)) {
      console.error(
        "[checkout] Payment session failed.",
        error instanceof Error ? error.name : "unknown",
      );
    }
    return { status: "error", key: checkoutErrorKey(failureCode(error)) };
  }
}

/**
 * Called after Stripe confirms the payment. Completion is idempotent and runs
 * server-side through Medusa; the browser cannot declare an order paid.
 */
export async function completeCheckoutAction(
  locale: string,
): Promise<{ status: "error"; key: string }> {
  const resolvedLocale = hasLocale(routing.locales, locale) ? locale : "ro";

  try {
    await guardMutation("checkout:complete");
  } catch (error) {
    return { status: "error", key: mutationErrorKey(error) ?? "errorPayment" };
  }

  try {
    await completeCheckout();
  } catch (error) {
    if (!(error instanceof CheckoutError)) {
      console.error(
        "[checkout] Order completion failed.",
        error instanceof Error ? error.name : "unknown",
      );
    }
    return { status: "error", key: checkoutErrorKey(failureCode(error)) };
  }

  revalidatePath(`/${resolvedLocale}/cart`);
  redirect(`/${resolvedLocale}/checkout/confirmation`);
}
