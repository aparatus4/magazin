"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { hasLocale } from "next-intl";
import { routing } from "@/i18n/routing";
import { CartError } from "@/lib/cart/policy";
import {
  CHECKOUT_QUERY_KEY,
  CheckoutAddressSchema,
  CheckoutError,
  isShippingOptionId,
} from "@/lib/checkout/policy";
import { saveCheckoutAddress } from "@/lib/checkout/save-address";
import { selectCheckoutShippingOption } from "@/lib/checkout/shipping";

/**
 * Checkout Server Actions. Each one is a public POST endpoint: it parses its
 * own form, re-derives the cart and its prices from the server, and returns a
 * message key rather than provider or validation detail. Next.js verifies the
 * request origin for Server Actions, and the cart cookie is HttpOnly.
 */

const resolveLocale = (value: FormDataEntryValue | null) =>
  hasLocale(routing.locales, value) ? value : null;

const field = (formData: FormData, name: string): string | undefined => {
  const value = formData.get(name);
  return typeof value === "string" ? value : undefined;
};

const backToCheckout = (locale: string, code?: string) =>
  `/${locale}/checkout${code ? `?${CHECKOUT_QUERY_KEY}=${code}` : ""}`;

const failureCode = (error: unknown): string => {
  if (error instanceof CheckoutError) return error.code;
  if (error instanceof CartError) return error.code;
  return "checkout_failed";
};

export async function saveCheckoutAddressAction(formData: FormData): Promise<void> {
  const locale = resolveLocale(formData.get("locale")) ?? "ro";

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
    await saveCheckoutAddress(parsed.data);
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
  redirect(backToCheckout(locale));
}

export async function selectShippingOptionAction(formData: FormData): Promise<void> {
  const locale = resolveLocale(formData.get("locale")) ?? "ro";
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
  redirect(backToCheckout(locale));
}
