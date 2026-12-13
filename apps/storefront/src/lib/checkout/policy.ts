/**
 * Checkout contract shared by the checkout server layer, its Server Actions,
 * and the unit tests. Pure by design: no `server-only`, no `next/headers`, and
 * no `process.env` reads, so `node --test` can exercise every rule without a
 * live Medusa instance.
 *
 * This module never decides money. Prices, tax, and totals stay Medusa's;
 * `../cart/policy.ts` verifies them, and the checkout layer only decides what
 * may be submitted and what may be shown.
 */

import type { HttpTypes } from "@medusajs/types";
import { fromMedusaAmount } from "@forma/contracts/money";
import { z } from "zod";

/** Romania-only launch. An EU region is a later, deliberate change. */
export const CHECKOUT_COUNTRY_CODE = "ro";

/** A storefront ships one parcel per order; more than this is a red flag. */
export const MAX_SHIPPING_OPTIONS = 10;

/**
 * Only Stripe is enabled until D-14 records the cash-on-delivery policy and a
 * server-side eligibility guard exists (PLAN §5.6). The system provider must
 * never be reachable from the storefront.
 */
export const STRIPE_PROVIDER_PREFIX = "pp_stripe_";

export type CheckoutErrorCode =
  | "missing_cart"
  | "empty_cart"
  | "cart_rejected"
  | "cart_changed"
  | "region_unavailable"
  | "no_shipping_options"
  | "invalid_shipping_option"
  | "shipping_failed"
  | "payment_unavailable"
  | "payment_failed"
  | "order_failed";

export class CheckoutError extends Error {
  readonly code: CheckoutErrorCode;

  constructor(code: CheckoutErrorCode) {
    // Codes only: no address, email, price, or cart id in a logged message.
    super(`Checkout operation rejected: ${code}`);
    this.name = "CheckoutError";
    this.code = code;
  }
}

/**
 * Normalises a Romanian phone number to E.164 (`+40` plus the nine-digit
 * national number). Accepts `+40`, `0040`, a bare `40`, or a leading `0`, with
 * spaces, dots, parentheses, and dashes removed. Anything else is rejected
 * rather than guessed.
 */
export function normalizeRoPhone(value: string): string | null {
  const compact = value.trim().replace(/[\s().-]/g, "");
  if (!compact) return null;

  let national: string;
  if (compact.startsWith("+40")) national = compact.slice(3);
  else if (compact.startsWith("0040")) national = compact.slice(4);
  else if (compact.startsWith("40") && compact.length === 11) national = compact.slice(2);
  else if (compact.startsWith("0")) national = compact.slice(1);
  else if (compact.length === 9) national = compact;
  else return null;

  return /^[237]\d{8}$/.test(national) ? `+40${national}` : null;
}

const bounded = (max: number) => z.string().trim().min(1).max(max);

const phoneField = z
  .string()
  .trim()
  .min(6)
  .max(32)
  .transform((value, ctx) => {
    const normalized = normalizeRoPhone(value);
    if (!normalized) {
      ctx.addIssue({ code: "custom", message: "invalid_phone" });
      return z.NEVER;
    }
    return normalized;
  });

/**
 * The address a customer may submit. Strict: an unknown field is a bug or a
 * tampered form, never something to silently drop. The country is fixed
 * because shipping is Romania-only at launch.
 */
export const CheckoutAddressSchema = z.strictObject({
  firstName: bounded(60),
  lastName: bounded(60),
  email: z.email().max(254).transform((value) => value.trim().toLowerCase()),
  phone: phoneField,
  address1: bounded(120).pipe(z.string().min(4)),
  address2: z
    .string()
    .trim()
    .max(120)
    .transform((value) => (value === "" ? undefined : value))
    .optional(),
  city: bounded(80),
  province: z
    .string()
    .trim()
    .max(80)
    .transform((value) => (value === "" ? undefined : value))
    .optional(),
  postalCode: z.string().trim().regex(/^\d{6}$/),
  countryCode: z.literal(CHECKOUT_COUNTRY_CODE),
});

export type CheckoutAddress = z.infer<typeof CheckoutAddressSchema>;

/**
 * Maps the validated address onto Medusa's Store API shape. `country_code`
 * uses the region's lower-case ISO form; the phone is already E.164.
 */
export function toMedusaAddress(address: CheckoutAddress): HttpTypes.StoreAddAddress {
  return {
    first_name: address.firstName,
    last_name: address.lastName,
    phone: address.phone,
    address_1: address.address1,
    address_2: address.address2 ?? null,
    city: address.city,
    province: address.province ?? null,
    postal_code: address.postalCode,
    country_code: CHECKOUT_COUNTRY_CODE,
  };
}

const SHIPPING_OPTION_ID_PATTERN = /^so_[0-9A-Za-z]{6,64}$/;
const PAYMENT_PROVIDER_ID_PATTERN = /^pp_[0-9A-Za-z_]{3,80}$/;
const SHIPPING_METHOD_ID_PATTERN = /^sm_[0-9A-Za-z]{6,64}$/;

export const isShippingOptionId = (value: unknown): value is string =>
  typeof value === "string" && SHIPPING_OPTION_ID_PATTERN.test(value);

export const isShippingMethodId = (value: unknown): value is string =>
  typeof value === "string" && SHIPPING_METHOD_ID_PATTERN.test(value);

export const isPaymentProviderId = (value: unknown): value is string =>
  typeof value === "string" && PAYMENT_PROVIDER_ID_PATTERN.test(value);

export interface ShippingOptionLike {
  id?: string | null;
  name?: string | null;
  amount?: number | null;
  price_type?: string | null;
  insufficient_inventory?: boolean | null;
}

export interface ShippingOptionSummary {
  id: string;
  name: string;
  /** Integer minor units (bani), VAT-inclusive per the Romania region. */
  amount: number;
}

/**
 * Filters the fulfilment module's answer down to what the page may render.
 * An option without a usable integer price, without an id, or with
 * insufficient inventory is dropped rather than displayed as "unavailable":
 * a customer cannot choose what they cannot pay for.
 */
export function summarizeShippingOptions(
  options: readonly ShippingOptionLike[],
): ShippingOptionSummary[] {
  const seen = new Set<string>();
  const summaries: ShippingOptionSummary[] = [];

  for (const option of options) {
    if (!isShippingOptionId(option.id)) continue;
    if (seen.has(option.id)) continue;
    if (option.insufficient_inventory === true) continue;

    const name = (option.name ?? "").trim();
    if (!name || name.length > 80) continue;

    const amount = option.amount;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) continue;

    seen.add(option.id);
    // Medusa answers major units (25.00); the page and the VAT row are bani.
    summaries.push({ id: option.id, name, amount: fromMedusaAmount(amount) });
  }

  return summaries
    .sort((a, b) => a.amount - b.amount || a.name.localeCompare(b.name))
    .slice(0, MAX_SHIPPING_OPTIONS);
}

/**
 * Re-checks a submitted option against the server's own list. The form only
 * carries an id; the amount is never accepted from the browser.
 */
export function findShippingOption(
  options: readonly ShippingOptionSummary[],
  optionId: string,
): ShippingOptionSummary | null {
  if (!isShippingOptionId(optionId)) return null;
  return options.find((option) => option.id === optionId) ?? null;
}

export interface PaymentProviderLike {
  id?: string | null;
  is_enabled?: boolean | null;
}

/**
 * Stripe client secrets are returned by the provider, never computed here.
 * Both the PaymentIntent (`pi_..._secret_...`) and SetupIntent (`seti_...`)
 * shapes are accepted; anything else is refused before it reaches Stripe.js.
 */
const PAYMENT_CLIENT_SECRET_PATTERN = /^(?:pi|seti)_[A-Za-z0-9]+_secret_[A-Za-z0-9]+$/;

export const isPaymentClientSecret = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 200 &&
  PAYMENT_CLIENT_SECRET_PATTERN.test(value);

/**
 * Picks the client secret for one provider out of a payment collection's
 * sessions. Sessions for other providers are ignored; a session without a
 * usable secret makes the payment step unavailable rather than silently
 * mounting Elements against the wrong intent.
 */
export function findPaymentClientSecret(
  sessions: readonly {
    provider_id?: string | null;
    data?: Record<string, unknown> | null;
  }[],
  providerId: string,
): string | null {
  const session = sessions.find((candidate) => candidate.provider_id === providerId);
  const secret = session?.data?.client_secret;

  return isPaymentClientSecret(secret) ? secret : null;
}

/**
 * Card payment only for now. The Stripe provider id is `pp_stripe_stripe`;
 * any other registered provider (including the system/manual provider) is
 * deliberately invisible until its decision is recorded.
 */
export function summarizeCardProviders(
  providers: readonly PaymentProviderLike[],
): { id: string }[] {
  const seen = new Set<string>();

  return providers
    .filter((provider): provider is { id: string; is_enabled?: boolean | null } => {
      if (!isPaymentProviderId(provider.id)) return false;
      if (!provider.id.startsWith(STRIPE_PROVIDER_PREFIX)) return false;
      if (provider.is_enabled === false) return false;
      return true;
    })
    .filter((provider) => {
      if (seen.has(provider.id)) return false;
      seen.add(provider.id);
      return true;
    })
    .map((provider) => ({ id: provider.id }));
}

export type CheckoutBlocker =
  | "empty_cart"
  | "missing_email"
  | "missing_address"
  | "missing_shipping"
  | "no_payment_provider";

export interface CheckoutReadinessInput {
  itemCount: number;
  email?: string | null;
  hasShippingAddress: boolean;
  shippingMethodCount: number;
  cardProviderCount: number;
}

export interface CheckoutReadiness {
  ready: boolean;
  blockers: CheckoutBlocker[];
}

/**
 * Everything the server requires before it will initialize a payment session.
 * `checkoutReadiness` is a UI/reporting aid: the payment session creation
 * re-validates against a freshly loaded cart, never against this DTO.
 */
export function checkoutReadiness(input: CheckoutReadinessInput): CheckoutReadiness {
  const blockers: CheckoutBlocker[] = [];

  if (input.itemCount <= 0) blockers.push("empty_cart");
  if (!input.email) blockers.push("missing_email");
  if (!input.hasShippingAddress) blockers.push("missing_address");
  if (input.shippingMethodCount !== 1) blockers.push("missing_shipping");
  if (input.cardProviderCount <= 0) blockers.push("no_payment_provider");

  return { ready: blockers.length === 0, blockers };
}

export const CHECKOUT_QUERY_KEY = "checkout";

/**
 * Query key that names the step a Server Action just unlocked. The Checkout
 * page turns it into a focus target, because a redirect back to the same route
 * is a soft navigation: React reconciles the tree in place, the submit button
 * stays (or loses) focus, and nothing announces the step that changed.
 */
export const CHECKOUT_FOCUS_KEY = "focus";

export type CheckoutFocusStep = "shipping" | "payment";

/** Only the two step ids the page renders are accepted; anything else is ignored. */
export function checkoutFocusStep(value: unknown): CheckoutFocusStep | null {
  if (Array.isArray(value)) return null;
  return value === "shipping" || value === "payment" ? value : null;
}


/** Translation key for a failure code; unknown codes fall back to generic copy. */
export function checkoutErrorKey(code: string): string {
  switch (code) {
    case "invalid_address":
      return "errorAddress";
    case "no_shipping_options":
    case "invalid_shipping_option":
    case "shipping_failed":
      return "errorShipping";
    case "payment_unavailable":
    case "payment_failed":
      return "errorPayment";
    case "missing_cart":
    case "empty_cart":
    case "cart_rejected":
    case "cart_changed":
      return "errorStale";
    case "rate_limited":
      return "errorThrottled";
    default:
      return "errorGeneric";
  }
}
