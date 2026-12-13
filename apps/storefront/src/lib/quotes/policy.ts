import type { QuoteStatus, QuoteSummaryDto } from "@forma/contracts/quote";

/**
 * The customer-facing rules for the quote pages.
 *
 * Pure on purpose: no `server-only`, no `process.env`, no `next/*`, no clock.
 * The pages, the Server Actions and `node --test` read the same table, so what a
 * customer is offered and what the request finally carries cannot disagree.
 *
 * What this module deliberately does **not** do is decide that a `sent` quote
 * has expired. `expires_at` is in the past by definition near the end of the
 * window, and reading the clock in a render path is forbidden here (the page
 * would then be a different page on every revalidation). The hourly sweep moves
 * the row to `expired`, and an acceptance that arrives inside the last hour is
 * refused by the server with a coded `QUOTE_EXPIRED`. The page renders both
 * answers honestly instead of predicting one.
 */

/** Ids are opaque, but they become path segments. */
export function isQuoteId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

/* -------------------------------------------------------------------------- *\
 * Status copy, tone and what the customer may do
 * -------------------------------------------------------------------------- */

const STATUS_KEYS: Record<QuoteStatus, string> = {
  draft: "statusDraft",
  upload_pending: "statusUploadPending",
  quarantined: "statusQuarantined",
  processing: "statusProcessing",
  review_required: "statusReviewRequired",
  estimated: "statusEstimated",
  sent: "statusSent",
  accepted: "statusAccepted",
  converted: "statusConverted",
  expired: "statusExpired",
  cancelled: "statusCancelled",
  rejected: "statusRejected",
};

export type QuoteTone = "progress" | "attention" | "done" | "muted";

const STATUS_TONES: Record<QuoteStatus, QuoteTone> = {
  draft: "muted",
  upload_pending: "progress",
  quarantined: "progress",
  processing: "progress",
  review_required: "attention",
  estimated: "progress",
  sent: "attention",
  accepted: "done",
  converted: "done",
  expired: "muted",
  cancelled: "muted",
  rejected: "muted",
};

export function quoteStatusKey(status: QuoteStatus): string {
  return STATUS_KEYS[status] ?? "statusDraft";
}

export function quoteStatusTone(status: QuoteStatus): QuoteTone {
  return STATUS_TONES[status] ?? "muted";
}

/**
 * What the studio is doing, in one sentence per state.
 *
 * The storefront's rule is that a customer is never told a stage is over when it
 * is not, and never shown a price the studio has not sent. `review_required`
 * and `estimated` therefore say a person is involved; `sent` is the only state
 * that offers acceptance.
 */
const STATUS_COPY_KEYS: Record<QuoteStatus, string> = {
  draft: "stateDraftCopy",
  upload_pending: "stateUploadPendingCopy",
  quarantined: "stateQuarantinedCopy",
  processing: "stateProcessingCopy",
  review_required: "stateReviewRequiredCopy",
  estimated: "stateEstimatedCopy",
  sent: "stateSentCopy",
  accepted: "stateAcceptedCopy",
  converted: "stateConvertedCopy",
  expired: "stateExpiredCopy",
  cancelled: "stateCancelledCopy",
  rejected: "stateRejectedCopy",
};

export function quoteStateCopyKey(status: QuoteStatus): string {
  return STATUS_COPY_KEYS[status] ?? "stateDraftCopy";
}

/** Terminal states: nothing more will happen to the row unless staff reopen it. */
const TERMINAL: ReadonlySet<QuoteStatus> = new Set(["converted", "expired", "cancelled", "rejected"]);

export function isTerminalQuoteStatus(status: QuoteStatus): boolean {
  return TERMINAL.has(status);
}

export interface QuoteCustomerActions {
  /** The one acceptance this page offers. */
  canAccept: boolean;
  /** Accepted but not yet converted: the card step. */
  canPay: boolean;
  /** Converted: there is an order to point at. */
  isPaid: boolean;
  /** Closed without money moving. */
  isClosed: boolean;
}

/**
 * The action set a *status* allows.
 *
 * `canAccept` is true for `sent` only. The three optimistic-concurrency tokens
 * the acceptance needs (aggregate version, spec revision, snapshot digest) come
 * from the DTO; a `sent` quote without them cannot be accepted, and that is a
 * server defect rather than a state the page invents around — the accept route
 * answers its own coded refusal.
 */
export function quoteCustomerActions(quote: {
  status: QuoteStatus;
}): QuoteCustomerActions {
  return {
    canAccept: quote.status === "sent",
    canPay: quote.status === "accepted",
    isPaid: quote.status === "converted",
    isClosed:
      quote.status === "expired" ||
      quote.status === "cancelled" ||
      quote.status === "rejected",
  };
}

/** The token triple the accept round trip echoes back. */
export interface QuoteAcceptanceTokens {
  expected_aggregate_version: number;
  accepted_spec_revision: number;
  snapshot_sha256: string;
}

/**
 * The three tokens, or `null` when the row does not carry a coherent set.
 *
 * A `sent` quote must have a price and its digest; a missing pair is refused
 * here rather than sent as a half-claim the server would reject with a message
 * the customer cannot act on.
 */
export function quoteAcceptanceTokens(quote: {
  status: QuoteStatus;
  aggregate_version: number;
  spec_revision: number;
  pricing: unknown;
  pricing_snapshot_sha256: string | null;
}): QuoteAcceptanceTokens | null {
  if (!quote.pricing || !quote.pricing_snapshot_sha256) return null;
  return {
    expected_aggregate_version: quote.aggregate_version,
    accepted_spec_revision: quote.spec_revision,
    snapshot_sha256: quote.pricing_snapshot_sha256,
  };
}

/* -------------------------------------------------------------------------- *\
 * Option labels
 *
 * `process_key`, `material_key` and `finish_key` are the studio's own data, not
 * an enum this app owns. There is no capabilities read on the storefront yet, so
 * the page renders the key with its separators opened up. `fdm` reads "FDM" and
 * `3k-resin` reads "3K Resin"; nothing is translated into a claim.
 * -------------------------------------------------------------------------- */

export function humanizeQuoteOption(key: string): string {
  return key
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) =>
      part.length <= 3 || /\d/.test(part)
        ? part.toUpperCase()
        : part.charAt(0).toUpperCase() + part.slice(1),
    )
    .join(" ");
}

/* -------------------------------------------------------------------------- *\
 * Errors
 *
 * The Store API answers stable codes (`PRICE_DRIFT`, `QUOTE_EXPIRED`, …). They
 * map to copy; anything unmapped is the generic line, never the provider text.
 * -------------------------------------------------------------------------- */

const ERROR_KEYS: Record<string, string> = {
  QUOTE_NOT_FOUND: "errorNotFound",
  QUOTE_EXPIRED: "errorExpired",
  PRICE_DRIFT: "errorPriceDrift",
  QUOTE_STATE_INVALID: "errorStateChanged",
  PAYMENT_INCOMPLETE: "errorPaymentIncomplete",
  CHECKOUT_ALREADY_COMPLETED: "errorAlreadyPaid",
  PROVIDER_NOT_CONFIGURED: "errorPaymentUnavailable",
  SHIPPING_OPTION_INVALID: "errorDelivery",
  SHIPPING_OPTION_MISSING: "errorDelivery",
  SHIPPING_OPTION_REQUIRED: "errorDelivery",
  CART_TOTAL_INVALID: "errorPayment",
};

export function quoteErrorKey(code: string | null | undefined): string {
  if (!code) return "errorGeneric";
  return ERROR_KEYS[code] ?? "errorGeneric";
}

/** Newest first is the API's order; this is the page's own guard for a re-sort. */
export function newestQuoteFirst(
  quotes: readonly QuoteSummaryDto[],
): QuoteSummaryDto[] {
  return [...quotes].sort((a, b) => b.created_at.localeCompare(a.created_at));
}
