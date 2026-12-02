import type { CommissionStatus } from "@forma/contracts/commission"

/**
 * The customer-facing email moments of §9.6, as pure decisions.
 *
 * Nothing here touches Medusa, the database or the network: the workflow emits
 * an event, the subscriber resolves the recipient, and this module answers the
 * three questions that must be testable without either of them — does this
 * transition deserve an email, which template renders it, and what is its
 * deduplication key.
 */

export const COMMISSION_EMAIL_MOMENTS = [
  "brief_received",
  "quote_ready",
  "deposit_captured",
  "proof_ready",
  "changes_requested",
  "approval_recorded",
  "printing",
  "shipped",
  "balance_checkout",
] as const

export type CommissionEmailMoment = (typeof COMMISSION_EMAIL_MOMENTS)[number]

/**
 * Template names registered in `modules/resend-notification/templates`.
 *
 * The verifier asserts each of these is present in the registry, so a renamed
 * template fails a check instead of failing at send time.
 */
export const COMMISSION_EMAIL_TEMPLATES: Record<CommissionEmailMoment, string> = {
  brief_received: "commission-brief-received-template",
  quote_ready: "commission-quote-ready-template",
  deposit_captured: "commission-deposit-captured-template",
  proof_ready: "commission-proof-ready-template",
  changes_requested: "commission-changes-requested-template",
  approval_recorded: "commission-approval-recorded-template",
  printing: "commission-printing-template",
  shipped: "commission-shipped-template",
  balance_checkout: "commission-balance-checkout-template",
}

/**
 * Emitted by `create-commission` and `transition-commission` through
 * `emitEventStep`, which releases the event only after the workflow commits —
 * so an email can never announce a state change that was rolled back.
 */
export const COMMISSION_STATUS_CHANGED_EVENT = "commission.status_changed"

/** Medusa ids are bare ULIDs (no `commission_` prefix). */
export const COMMISSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

export type CommissionMomentInput = {
  /** `null` only for the moment a brief is created; transitions always name it. */
  from_status: CommissionStatus | null
  to_status: CommissionStatus
}

/**
 * Which of the nine moments this edge is, or `null` for the edges that are
 * deliberately silent.
 *
 * Silent on purpose: `review` (internal triage), `deposit_pending` (the staff
 * quote is sent with the price), `finishing` (no customer action), every
 * `review` rollback, `changes_requested > sculpting` (the artist restarting —
 * the customer was already told their notes arrived), and `cancelled` (a
 * cancellation conversation precedes the transition — staff run it with the
 * customer and the reason is recorded on the event — and a refund is a
 * separate finance action, so the nine moments never include one).
 */
export function resolveCommissionEmailMoment(
  input: CommissionMomentInput,
): CommissionEmailMoment | null {
  const { from_status: from, to_status: to } = input

  switch (to) {
    case "brief_received":
      return from === null ? "brief_received" : null
    case "quote_sent":
      return from === "review" ? "quote_ready" : null
    // `deposit_pending > sculpting` is the only edge into sculpting, and its
    // guard requires a captured deposit — so this is the "we received your
    // deposit" moment, not a generic status change.
    case "sculpting":
      return from === "deposit_pending" ? "deposit_captured" : null
    case "proof_sent":
      return from === "sculpting" ? "proof_ready" : null
    case "changes_requested":
      return from === "proof_sent" ? "changes_requested" : null
    case "approved":
      return from === "proof_sent" ? "approval_recorded" : null
    case "printing":
      return from === "approved" ? "printing" : null
    case "balance_pending":
      return from === "finishing" ? "balance_checkout" : null
    // A zero-balance commission skips `balance_pending` and ships from
    // `finishing`; both edges must announce the shipment.
    case "shipped":
      return from === "finishing" || from === "balance_pending" ? "shipped" : null
    default:
      return null
  }
}

/**
 * `(commission_id, moment, revision)` — §9.6's deduplication triple.
 *
 * `revision` is the commission's `aggregate_version` at the moment the event was
 * appended: it is incremented in the same transaction that writes the event, so
 * a replayed bus delivery carries the same revision (deduplicated by Medusa's
 * notification `idempotency_key`) while a genuinely later state carries a new
 * one. The notification module skips a key whose stored status is not
 * `failure`, so a failed send is retried by the next identical event.
 */
export function commissionNotificationKey(input: {
  commission_id: string
  moment: CommissionEmailMoment
  revision: number
}): string {
  return `${input.commission_id}:${input.moment}:${input.revision}`
}

/**
 * The storefront origin the account link must point at.
 *
 * `STORE_CORS` is the only storefront origin Medusa already knows; the Resend
 * provider uses its first entry as the brand link, and the account link follows
 * the same rule so both agree. Returns `null` for anything that is not a bare
 * http(s) origin, and the caller then skips the email rather than sending a
 * broken link.
 */
export function readStorefrontOrigin(storeCors: string | undefined): string | null {
  const first = storeCors?.split(",")[0]?.trim()
  if (!first) return null

  try {
    const url = new URL(first)
    if (url.protocol !== "http:" && url.protocol !== "https:") return null
    if (url.pathname !== "/" || url.search || url.hash) return null
    return url.origin
  } catch {
    return null
  }
}

/** `/ro` is the default locale (§4.6); the account page is customer-only. */
export function buildCommissionAccountUrl(
  origin: string,
  commissionId: string,
): string {
  return `${origin.replace(/\/+$/, "")}/ro/account/commissions/${encodeURIComponent(commissionId)}`
}
