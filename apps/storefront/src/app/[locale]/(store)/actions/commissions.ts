"use server";

import { revalidatePath, revalidateTag } from "next/cache";
import { cookies } from "next/headers";
import { hasLocale } from "next-intl";
import { z } from "zod";
import { routing } from "@/i18n/routing";
import { readAnalyticsState } from "@/lib/analytics/consent";
import {
  approveProof,
  clearAnalyticsConsent,
  createCommission,
  deleteCommissionAsset,
  requestProofChanges,
  startCommissionCheckout,
  withdrawMarketingConsent,
  type CommissionCheckout,
} from "@/lib/commissions/api";
import {
  COMMISSION_OPTIONS,
  NO_PLINTH,
  commissionErrorKey,
  isCommissionId,
  isCommissionOption,
  PORTRAIT_CONSENT_VERSION,
} from "@/lib/commissions/policy";
import { getCustomerSession } from "@/lib/auth/session";
import { GALLERY_TAG } from "@/lib/medusa/cache-tags";
import { mutationErrorKey } from "@/lib/security/policy";
import { guardMutation } from "@/lib/security/request";

/**
 * The Portrait Studio's mutations.
 *
 * Every action is a public POST endpoint: it parses its own form strictly, takes
 * the customer from the session (never from the form), and answers with an i18n
 * key instead of provider detail. Prices, versions and charge state are never
 * accepted from the browser — the tokens below are optimistic-concurrency
 * values the server compares, not values it trusts.
 */

const resolveLocale = (value: FormDataEntryValue | null) =>
  typeof value === "string" && hasLocale(routing.locales, value) ? value : null;

const readField = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
};

/* -------------------------------------------------------------------------- *
 * Start a brief
 * -------------------------------------------------------------------------- */

export type BriefActionState =
  | { status: "idle" }
  | { status: "error"; key: string }
  | {
      status: "created";
      id: string;
      locale: string;
      /** The brief as accepted, for the funnel's non-sensitive start event. */
      brief: {
        subject_type: string;
        style_key: string;
        size_key: string;
        finish_key: string;
        plinth_key: string | null;
      };
    };

const optionField = (group: keyof typeof COMMISSION_OPTIONS) =>
  z.string().refine((value) => isCommissionOption(group, value));

const briefSchema = z.object({
  subject: optionField("subject"),
  style: optionField("style"),
  size: optionField("size"),
  finish: optionField("finish"),
  plinth: z
    .string()
    .refine((value) => value === NO_PLINTH || isCommissionOption("plinth", value)),
  giftNote: z.string().max(500).optional(),
  deadline: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  consent: z.literal("on"),
});

export async function createBriefAction(
  _previousState: BriefActionState,
  formData: FormData,
): Promise<BriefActionState> {
  const locale = resolveLocale(formData.get("locale"));
  if (!locale) return { status: "error", key: "errorGeneric" };

  try {
    await guardMutation("commission:create");
  } catch (error) {
    return { status: "error", key: mutationErrorKey(error) ?? "errorGeneric" };
  }

  const session = await getCustomerSession();
  if (!session) return { status: "error", key: "errorSessionExpired" };

  const parsed = briefSchema.safeParse({
    subject: readField(formData, "subject"),
    style: readField(formData, "style"),
    size: readField(formData, "size"),
    finish: readField(formData, "finish"),
    plinth: readField(formData, "plinth") || NO_PLINTH,
    giftNote: readField(formData, "giftNote") || undefined,
    deadline: readField(formData, "deadline") || undefined,
    consent: readField(formData, "consent"),
  });

  if (!parsed.success) {
    return { status: "error", key: "errorInvalidInput" };
  }

  // The consenting browser's anonymous id (D-42). It is read here rather than in
  // the form so a hand-edited POST cannot claim consent the browser rejected,
  // and it travels with the brief so Medusa's server-side funnel events join the
  // same visitor. Absent by default: analytics is opt-in.
  const cookieHeader = (await cookies())
    .getAll()
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
  const analytics = readAnalyticsState(cookieHeader);

  const result = await createCommission(session.token, {
    subject_type: parsed.data.subject,
    style_key: parsed.data.style,
    size_key: parsed.data.size,
    finish_key: parsed.data.finish,
    ...(parsed.data.plinth === NO_PLINTH ? {} : { plinth_key: parsed.data.plinth }),
    ...(parsed.data.giftNote ? { gift_note: parsed.data.giftNote.slice(0, 500) } : {}),
    // A date input is a calendar day; the contract wants an instant. Midday UTC
    // keeps the same date in both Romanian and UTC renderings.
    ...(parsed.data.deadline
      ? { requested_deadline: `${parsed.data.deadline}T12:00:00.000Z` }
      : {}),
    source_photo_consent: {
      accepted: true as const,
      consent_version: PORTRAIT_CONSENT_VERSION,
    },
    ...(analytics.consent === "granted" && analytics.id
      ? { analytics_id: analytics.id }
      : {}),
    // Absent when the widget is not configured; the Medusa route decides whether
    // a challenge was required for this account (§8.7.3 I).
    ...(readField(formData, "turnstileToken")
      ? { turnstile_token: readField(formData, "turnstileToken") }
      : {}),
  });

  if (!result.ok) {
    console.warn(`[commissions] Create refused (${result.failure.status}).`);
    return { status: "error", key: commissionErrorKey(result.failure.code) };
  }

  revalidatePath(`/${locale}/account/commissions`);
  return {
    status: "created",
    id: result.data.commission.id,
    locale,
    brief: {
      subject_type: parsed.data.subject,
      style_key: parsed.data.style,
      size_key: parsed.data.size,
      finish_key: parsed.data.finish,
      plinth_key: parsed.data.plinth === NO_PLINTH ? null : parsed.data.plinth,
    },
  };
}

/* -------------------------------------------------------------------------- *
 * Proof actions
 * -------------------------------------------------------------------------- */

export type ProofActionState =
  | { status: "idle" }
  | { status: "error"; key: string }
  | { status: "done"; key: string };

const proofSchema = z.object({
  commissionId: z.string().refine(isCommissionId),
  expectedAggregateVersion: z.coerce.number().int().positive(),
  proofRevision: z.coerce.number().int().positive(),
  message: z.string().trim().max(1000).optional(),
});

async function proofAction(
  formData: FormData,
  run: (
    token: string,
    id: string,
    input: { expected_aggregate_version: number; proof_revision: number; message?: string },
  ) => Promise<{ ok: true } | { ok: false; failure: { status: number; code: string | null } }>,
  successKey: string,
): Promise<ProofActionState> {
  const locale = resolveLocale(formData.get("locale"));
  if (!locale) return { status: "error", key: "errorGeneric" };

  try {
    await guardMutation("commission:proof");
  } catch (error) {
    return { status: "error", key: mutationErrorKey(error) ?? "errorGeneric" };
  }

  const session = await getCustomerSession();
  if (!session) return { status: "error", key: "errorSessionExpired" };

  const parsed = proofSchema.safeParse({
    commissionId: readField(formData, "commissionId"),
    expectedAggregateVersion: readField(formData, "expectedAggregateVersion"),
    proofRevision: readField(formData, "proofRevision"),
    message: readField(formData, "message") || undefined,
  });

  if (!parsed.success) {
    return { status: "error", key: "errorInvalidInput" };
  }

  const result = await run(session.token, parsed.data.commissionId, {
    expected_aggregate_version: parsed.data.expectedAggregateVersion,
    proof_revision: parsed.data.proofRevision,
    ...(parsed.data.message ? { message: parsed.data.message } : {}),
  });

  if (!result.ok) {
    return { status: "error", key: commissionErrorKey(result.failure.code) };
  }

  revalidatePath(`/${locale}/account/commissions`);
  revalidatePath(`/${locale}/account/commissions/${parsed.data.commissionId}`);
  return { status: "done", key: successKey };
}

export async function approveProofAction(
  _previousState: ProofActionState,
  formData: FormData,
): Promise<ProofActionState> {
  return proofAction(
    formData,
    async (token, id, input) =>
      approveProof(token, id, {
        expected_aggregate_version: input.expected_aggregate_version,
        proof_revision: input.proof_revision,
      }),
    "approved",
  );
}

export async function requestProofChangesAction(
  _previousState: ProofActionState,
  formData: FormData,
): Promise<ProofActionState> {
  if (!readField(formData, "message")) {
    return { status: "error", key: "errorMessageRequired" };
  }

  return proofAction(
    formData,
    async (token, id, input) =>
      requestProofChanges(token, id, {
        expected_aggregate_version: input.expected_aggregate_version,
        proof_revision: input.proof_revision,
        message: input.message ?? "",
      }),
    "proofChangesSent",
  );
}

/* -------------------------------------------------------------------------- *
 * Delete a photograph on request (§9.6 item 2357)
 * -------------------------------------------------------------------------- */

export type PhotoActionState =
  | { status: "idle" }
  | { status: "error"; key: string }
  | { status: "done" };

const deletePhotoSchema = z.object({
  commissionId: z.string().refine(isCommissionId),
  assetId: z.string().refine(isCommissionId),
});

/**
 * The customer's deletion request. Immediate, no 30-day window, and it outranks
 * the promotional-use permission — the copy on the button says so.
 *
 * The asset id is the row id the detail DTO carries, never an object key; Medusa
 * re-checks ownership and the Module Link, so a hand-edited form can only name
 * an asset the session already owns. A repeat answers `already_deleted`, which
 * is still a success.
 */
export async function deletePhotoAction(
  _previousState: PhotoActionState,
  formData: FormData,
): Promise<PhotoActionState> {
  const locale = resolveLocale(formData.get("locale"));
  if (!locale) return { status: "error", key: "errorGeneric" };

  try {
    await guardMutation("commission:delete");
  } catch (error) {
    return { status: "error", key: mutationErrorKey(error) ?? "errorGeneric" };
  }

  const session = await getCustomerSession();
  if (!session) return { status: "error", key: "errorSessionExpired" };

  const parsed = deletePhotoSchema.safeParse({
    commissionId: readField(formData, "commissionId"),
    assetId: readField(formData, "assetId"),
  });

  if (!parsed.success) {
    return { status: "error", key: "errorInvalidInput" };
  }

  const result = await deleteCommissionAsset(
    session.token,
    parsed.data.commissionId,
    parsed.data.assetId,
  );

  if (!result.ok) {
    console.warn(`[commissions] Delete refused (${result.failure.status}).`);
    return { status: "error", key: "errorGeneric" };
  }

  revalidatePath(`/${locale}/account/commissions`);
  revalidatePath(`/${locale}/account/commissions/${parsed.data.commissionId}`);
  return { status: "done" };
}

/* -------------------------------------------------------------------------- *
 * Withdraw the promotional permission (D-39.8, customer half)
 * -------------------------------------------------------------------------- */

export type MarketingConsentActionState =
  | { status: "idle" }
  | { status: "error"; key: string }
  | { status: "done" };

const marketingConsentSchema = z.object({
  commissionId: z.string().refine(isCommissionId),
  assetId: z.string().refine(isCommissionId),
});

/**
 * The owner takes a photograph out of the public gallery.
 *
 * Separate from `deletePhotoAction` on purpose: the photograph stays in the
 * commission, only its published copy and the recorded permission go. Medusa
 * purges the derivative before clearing the row (D-39.9), so a failed purge is
 * a retryable refusal, not a silent "withdrawn" that left the picture up.
 *
 * A repeat is a success (the server writes no second event), and the gallery
 * cache is cleared here because the withdrawal is exactly what the public page
 * must stop showing.
 */
export async function withdrawMarketingConsentAction(
  _previousState: MarketingConsentActionState,
  formData: FormData,
): Promise<MarketingConsentActionState> {
  const locale = resolveLocale(formData.get("locale"));
  if (!locale) return { status: "error", key: "errorGeneric" };

  try {
    // The same budget as the deletion request: both erase media for one asset.
    await guardMutation("commission:delete");
  } catch (error) {
    return { status: "error", key: mutationErrorKey(error) ?? "errorGeneric" };
  }

  const session = await getCustomerSession();
  if (!session) return { status: "error", key: "errorSessionExpired" };

  const parsed = marketingConsentSchema.safeParse({
    commissionId: readField(formData, "commissionId"),
    assetId: readField(formData, "assetId"),
  });

  if (!parsed.success) {
    return { status: "error", key: "errorInvalidInput" };
  }

  const result = await withdrawMarketingConsent(
    session.token,
    parsed.data.commissionId,
    parsed.data.assetId,
  );

  if (!result.ok) {
    // The status only: a body or a provider message never reaches the browser.
    console.warn(`[commissions] Marketing withdrawal refused (${result.failure.status}).`);
    return { status: "error", key: commissionErrorKey(result.failure.code) };
  }

  revalidatePath(`/${locale}/account/commissions`);
  revalidatePath(`/${locale}/account/commissions/${parsed.data.commissionId}`);
  revalidateTag(GALLERY_TAG, "max");
  return { status: "done" };
}

/* -------------------------------------------------------------------------- *
 * Deposit and balance checkout
 * -------------------------------------------------------------------------- */

export type CheckoutActionState =
  | { status: "ready"; checkout: CommissionCheckout }
  | { status: "error"; key: string };

/**
 * Starts (or resumes) the server-priced checkout and returns only what Stripe.js
 * needs: the PaymentIntent client secret. The amount, the currency and the
 * charge row belong to Medusa; this action never sees a price from the browser.
 */
export async function startCommissionCheckoutAction(
  commissionId: string,
  purpose: "deposit" | "balance",
): Promise<CheckoutActionState> {
  try {
    await guardMutation("commission:checkout");
  } catch (error) {
    return { status: "error", key: mutationErrorKey(error) ?? "errorGeneric" };
  }

  const session = await getCustomerSession();
  if (!session) return { status: "error", key: "errorSessionExpired" };
  if (!isCommissionId(commissionId)) return { status: "error", key: "errorGeneric" };

  const result = await startCommissionCheckout(session.token, commissionId, purpose);

  if (!result.ok) {
    return { status: "error", key: commissionErrorKey(result.failure.code) };
  }

  if (!result.data.client_secret) {
    // `NO_BALANCE_DUE`/`REPLAY` without a secret means there is nothing to pay.
    return { status: "error", key: commissionErrorKey(result.data.reason) };
  }

  return { status: "ready", checkout: result.data };
}

/* -------------------------------------------------------------------------- *
 * Withdraw analytics consent (D-42)
 * -------------------------------------------------------------------------- */

export type AnalyticsConsentActionState = {
  /** True when Medusa is not holding an id for this customer any more. */
  ok: boolean;
  cleared: number;
};

/**
 * The server half of turning analytics off.
 *
 * The browser-side cookies are cleared by the caller whether or not this
 * succeeds, so a shopper's choice always takes effect locally. What this adds is
 * the part the browser cannot reach: detaching the anonymous id from the
 * commissions that already carry it, so the deposit, approval and balance events
 * stop too — otherwise "turned off" would only mean "turned off for new visits".
 *
 * Anonymous visitors have nothing stored server-side, so no session is not an
 * error. A failed call is logged by status only; the toggle never shows a
 * provider error for an analytics preference.
 */
export async function withdrawAnalyticsConsentAction(): Promise<AnalyticsConsentActionState> {
  try {
    await guardMutation("analytics:consent");
  } catch (error) {
    console.warn(
      `[analytics] Withdrawal refused (${mutationErrorKey(error) ?? "rejected"}).`,
    );
    return { ok: false, cleared: 0 };
  }

  const session = await getCustomerSession();
  if (!session) return { ok: true, cleared: 0 };

  const result = await clearAnalyticsConsent(session.token);
  if (!result.ok) {
    console.warn(`[analytics] Withdrawal not stored (${result.failure.status}).`);
    return { ok: false, cleared: 0 };
  }

  return { ok: true, cleared: result.data.cleared };
}
