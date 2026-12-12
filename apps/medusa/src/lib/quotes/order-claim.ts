/**
 * The line-item claim, checked where the order exists (§8.7.3 G10).
 *
 * `convert-quote-to-cart` writes `{ quote_id, accepted_spec_revision }` into the
 * line item's metadata and the price onto the line. Metadata is a **claim the
 * cart's writer chose**: an admin retry, an imported order or a future native
 * cart route can all put anything there. Authority is the Quote↔Cart Module
 * Link, which the subscriber resolves separately; this module answers the other
 * half — "does the money on the placed order still match the price the customer
 * accepted, at the revision they accepted?"
 *
 * Pure on purpose: the subscriber's job is I/O, and the decision here is worth
 * testing without a database.
 */

import { fromMedusaAmount } from "@forma/contracts/money"

export type QuoteOrderLine = {
  id: string
  unit_price: number | null
  quantity: number | null
  metadata: Record<string, unknown> | null
}

export const QUOTE_ORDER_CLAIM_CODES = [
  "QUOTE_LINE_CLAIM_MISSING",
  "QUOTE_LINE_CLAIM_AMBIGUOUS",
  "QUOTE_LINE_PRICE_MISMATCH",
  "QUOTE_LINE_REVISION_MISMATCH",
] as const
export type QuoteOrderClaimCode = (typeof QUOTE_ORDER_CLAIM_CODES)[number]

export type QuoteOrderClaimVerdict =
  | { ok: true; line_id: string }
  | { ok: false; code: QuoteOrderClaimCode; line_id: string | null }

export type QuoteOrderClaimExpectation = {
  quote_id: string
  /** The revision the customer accepted (== the quote's `spec_revision`). */
  spec_revision: number
  /** The snapshot's unit price, in minor units. */
  unit_minor: number
}

function claimOf(line: QuoteOrderLine): {
  quote_id: string | null
  revision: number | null
} {
  const metadata = line.metadata ?? {}
  const quoteId = typeof metadata.quote_id === "string" ? metadata.quote_id : null
  const revision = metadata.accepted_spec_revision
  return {
    quote_id: quoteId,
    revision: typeof revision === "number" ? revision : null,
  }
}

export function evaluateQuoteOrderClaim(
  expectation: QuoteOrderClaimExpectation,
  lines: readonly QuoteOrderLine[],
): QuoteOrderClaimVerdict {
  const claiming = lines.filter(
    (line) => claimOf(line).quote_id === expectation.quote_id,
  )

  if (claiming.length === 0) {
    return { ok: false, code: "QUOTE_LINE_CLAIM_MISSING", line_id: null }
  }
  if (claiming.length > 1) {
    // Two lines claiming one quote would charge the model twice; that is never
    // a legitimate cart and must not be silently accepted.
    return { ok: false, code: "QUOTE_LINE_CLAIM_AMBIGUOUS", line_id: null }
  }

  const line = claiming[0]!
  const claim = claimOf(line)
  // Revision first: a stale revision means the customer accepted a different
  // model, and the price of that other model is beside the point.
  if (claim.revision !== expectation.spec_revision) {
    return { ok: false, code: "QUOTE_LINE_REVISION_MISMATCH", line_id: line.id }
  }
  if (line.unit_price === null) {
    return { ok: false, code: "QUOTE_LINE_PRICE_MISMATCH", line_id: line.id }
  }
  // The line carries Medusa's major-unit amount; the expectation is bani.
  if (fromMedusaAmount(line.unit_price) !== expectation.unit_minor) {
    return { ok: false, code: "QUOTE_LINE_PRICE_MISMATCH", line_id: line.id }
  }
  return { ok: true, line_id: line.id }
}
