/**
 * The six quote emails of §9.7 item 2578, as pure decisions.
 *
 * Same split as the commission notifications: this module touches neither
 * Medusa nor the network, so the questions worth testing — which moment a
 * transition is, which template renders it, what its deduplication key is, and
 * where the account link points — are testable without an event bus.
 *
 * `analysis_ready` and `manual_review` are one bullet in the plan because they
 * are one moment for the customer ("we looked at your model"); they are two
 * moments here because the copy and the next action differ, and a customer
 * whose file needs a human should not read "your quote is ready".
 */

export const QUOTE_EMAIL_MOMENTS = [
  "received",
  "analysis_ready",
  "manual_review",
  "quote_sent",
  "expiring",
  "accepted",
  "rejected",
] as const

export type QuoteEmailMoment = (typeof QUOTE_EMAIL_MOMENTS)[number]

/**
 * Template names registered in `modules/resend-notification/templates`. The
 * verifier asserts the registry contains each of them, so a rename fails a
 * check rather than a send.
 */
export const QUOTE_EMAIL_TEMPLATES: Record<QuoteEmailMoment, string> = {
  received: "quote-received-template",
  analysis_ready: "quote-analysis-ready-template",
  manual_review: "quote-manual-review-template",
  quote_sent: "quote-sent-template",
  expiring: "quote-expiring-template",
  accepted: "quote-accepted-template",
  rejected: "quote-rejected-template",
}

/**
 * Emitted by the quote workflows through `emitEventStep`, so the email is
 * strictly downstream of a committed change (the commission precedent).
 */
export const QUOTE_NOTIFICATION_EVENT = "quote.notification"

/** Medusa ids are bare ULIDs (no `quote_` prefix). */
export const QUOTE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

/** How far ahead the hourly job warns a customer that an offer is ending. */
export const QUOTE_EXPIRING_WINDOW_HOURS = 72

/**
 * `(quote_id, moment, revision)` — the same deduplication triple the
 * commission emails use, enforced by Medusa's notification `idempotency_key`.
 *
 * The revision is the quote's `aggregate_version` at the emitting transition.
 * A replayed bus delivery carries the same revision and is deduplicated; an
 * hourly "expiring" sweep against the same revision sends once.
 */
export function quoteNotificationKey(input: {
  quote_id: string
  moment: QuoteEmailMoment
  revision: number
}): string {
  return `${input.quote_id}:${input.moment}:${input.revision}`
}

/** Same rule as the commission link: `STORE_CORS`'s first bare origin. */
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

/**
 * The account page every quote email links to.
 *
 * Deliberately the authenticated account root, not a quote deep link: the
 * customer quote pages are not built yet (the Store API exists, the UI does
 * not), and a link to a route that answers 404 is worse than a link to the
 * place the quote will appear. When the account quote page lands, this is the
 * one line to change.
 */
export function buildQuoteAccountUrl(origin: string): string {
  return `${origin.replace(/\/+$/, "")}/ro/account`
}
