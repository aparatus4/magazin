"use server";

import { revalidatePath } from "next/cache";
import { hasLocale } from "next-intl";
import { redirect } from "next/navigation";
import { z } from "zod";
import { routing } from "@/i18n/routing";
import { getCustomerSession } from "@/lib/auth/session";
import { CheckoutAddressSchema } from "@/lib/checkout/policy";
import {
  acceptQuote,
  completeQuotePayment,
  startQuotePayment,
} from "@/lib/quotes/api";
import { isQuoteId, quoteErrorKey } from "@/lib/quotes/policy";
import { MutationRejectedError, mutationErrorKey } from "@/lib/security/policy";
import { guardMutation } from "@/lib/security/request";

/**
 * The quote surface's mutations.
 *
 * Each action is a public POST endpoint: it parses its own input strictly, takes
 * the customer from the session (never from the form), re-derives the quote from
 * the server, and answers with an i18n key rather than provider or validation
 * detail. `guardMutation` requires a verifiable same-origin request and applies
 * the per-identity rate limit before any backend call.
 *
 * No price, currency, amount or customer id is accepted from the browser. The
 * acceptance carries the three optimistic-concurrency tokens the page was shown,
 * which the server compares — they are claims to check, not values to trust.
 */

const resolveLocale = (value: FormDataEntryValue | null) =>
  typeof value === "string" && hasLocale(routing.locales, value) ? value : null;

const readField = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
};

const quotePath = (locale: string, id: string) => `/${locale}/account/quotes/${id}`;

const acceptanceSchema = z.object({
  aggregate_version: z.coerce.number().int().positive(),
  spec_revision: z.coerce.number().int().positive(),
  snapshot_sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

/**
 * The one acceptance.
 *
 * A quote that is not `sent` any more, a price that moved, or an offer that
 * lapsed are three different coded refusals from the same route; each lands on
 * this page as its own line. Nothing is retried automatically — a second
 * acceptance would be a second commercial act.
 */
export async function acceptQuoteAction(formData: FormData): Promise<void> {
  const locale = resolveLocale(formData.get("locale")) ?? null;
  const id = readField(formData, "quoteId");

  if (!locale) redirect("/ro/account/quotes");
  // An id that is not the shape the API issues never reaches a request.
  if (!isQuoteId(id)) redirect(`/${locale}/account/quotes`);

  try {
    await guardMutation("quote:accept");
  } catch (error) {
    if (!(error instanceof MutationRejectedError)) throw error;
    redirect(`${quotePath(locale, id)}?error=${mutationErrorKey(error) ?? "errorGeneric"}`);
  }

  const session = await getCustomerSession();
  if (!session) {
    redirect(`/${locale}/account/login?next=${quotePath(locale, id)}`);
  }

  const parsed = acceptanceSchema.safeParse({
    aggregate_version: readField(formData, "aggregateVersion"),
    spec_revision: readField(formData, "specRevision"),
    snapshot_sha256: readField(formData, "snapshotSha256"),
  });

  if (!parsed.success) {
    redirect(`${quotePath(locale, id)}?error=errorStateChanged`);
  }

  const result = await acceptQuote(session.token, id, {
    expected_aggregate_version: parsed.data.aggregate_version,
    accepted_spec_revision: parsed.data.spec_revision,
    snapshot_sha256: parsed.data.snapshot_sha256,
  });

  if (!result.ok) {
    console.warn(`[quotes] Acceptance failed (${result.failure.status}).`);
    redirect(`${quotePath(locale, id)}?error=${quoteErrorKey(result.failure.code)}`);
  }

  // The detail page is request-scoped and `no-store`; the path revalidation is
  // for the layout's own cached reads, not for this row.
  revalidatePath(quotePath(locale, id));
  revalidatePath(`/${locale}/account/quotes`);
  redirect(`${quotePath(locale, id)}?accepted=1`);
}

/**
 * The card step's first half: build the payable cart and hand back only the
 * Payment Session's client secret.
 *
 * Called from the payment Client Component with the delivery address the
 * customer typed. The action re-validates that address with the same schema the
 * shop checkout uses, so a hand-edited POST cannot reach Medusa with a shape the
 * route refuses anyway.
 */
export type StartQuotePaymentState =
  | { status: "ready"; clientSecret: string; amount: number; currency: string }
  | { status: "error"; key: string };

const paymentInputSchema = z.object({
  quoteId: z.string().max(128),
  locale: z.string().max(8),
  firstName: z.string().max(120),
  lastName: z.string().max(120),
  email: z.string().max(254),
  phone: z.string().max(32),
  address1: z.string().max(240),
  address2: z.string().max(240).optional(),
  city: z.string().max(120),
  province: z.string().max(120).optional(),
  postalCode: z.string().max(24),
});

export async function startQuotePaymentAction(
  rawInput: unknown,
): Promise<StartQuotePaymentState> {
  // A Server Action is a public endpoint: the argument is a claim like any
  // other, so the shape is checked before the id is used as a path segment.
  const parsedInput = paymentInputSchema.safeParse(rawInput);
  if (!parsedInput.success) return { status: "error", key: "errorAddress" };

  const input = parsedInput.data;
  const id = input.quoteId;

  if (!isQuoteId(id)) return { status: "error", key: "errorNotFound" };

  try {
    await guardMutation("quote:payment");
  } catch (error) {
    return { status: "error", key: mutationErrorKey(error) ?? "errorGeneric" };
  }

  const session = await getCustomerSession();
  if (!session) return { status: "error", key: "errorSessionExpired" };

  const address = CheckoutAddressSchema.safeParse({
    firstName: input.firstName,
    lastName: input.lastName,
    email: input.email,
    phone: input.phone,
    address1: input.address1,
    address2: input.address2,
    city: input.city,
    province: input.province,
    postalCode: input.postalCode,
    // Romania is the only launch market; the form does not offer a choice.
    countryCode: "ro",
  });

  if (!address.success) return { status: "error", key: "errorAddress" };

  const result = await startQuotePayment(session.token, id, {
    email: address.data.email,
    shipping_address: {
      first_name: address.data.firstName,
      last_name: address.data.lastName,
      address_1: address.data.address1,
      address_2: address.data.address2 ?? null,
      city: address.data.city,
      postal_code: address.data.postalCode,
      province: address.data.province ?? null,
      country_code: "ro",
      phone: address.data.phone,
    },
  });

  if (!result.ok) {
    console.warn(`[quotes] Payment start failed (${result.failure.status}).`);
    return { status: "error", key: quoteErrorKey(result.failure.code) };
  }

  const { client_secret: clientSecret, amount, currency_code } = result.data.checkout;
  if (!clientSecret) return { status: "error", key: "errorPaymentUnavailable" };

  return { status: "ready", clientSecret, amount, currency: currency_code };
}

/**
 * The card step's second half: Medusa completes the cart.
 *
 * Stripe confirming in the browser is not an order; this is. Completion is
 * idempotent per cart id, so a double call answers the same order, and the
 * action redirects to that order rather than re-enabling the pay button — paying
 * twice would be a second charge.
 */
export type CompleteQuotePaymentState =
  | { status: "error"; key: string }
  | { status: "redirected" };

export async function completeQuotePaymentAction(
  quoteId: string,
  locale: string,
): Promise<CompleteQuotePaymentState> {
  const resolvedLocale = hasLocale(routing.locales, locale) ? locale : "ro";

  if (!isQuoteId(quoteId)) return { status: "error", key: "errorNotFound" };

  try {
    await guardMutation("quote:complete");
  } catch (error) {
    return { status: "error", key: mutationErrorKey(error) ?? "errorGeneric" };
  }

  const session = await getCustomerSession();
  if (!session) return { status: "error", key: "errorSessionExpired" };

  const result = await completeQuotePayment(session.token, quoteId);

  if (!result.ok) {
    console.warn(`[quotes] Completion failed (${result.failure.status}).`);
    return { status: "error", key: quoteErrorKey(result.failure.code) };
  }

  revalidatePath(`/${resolvedLocale}/account/quotes/${quoteId}`);
  redirect(`/${resolvedLocale}/account/orders/${result.data.order.id}?placed=1`);
}
