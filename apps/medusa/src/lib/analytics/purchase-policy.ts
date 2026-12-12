import { ANONYMOUS_ANALYTICS_ID_PATTERN } from "@forma/contracts/analytics"

/**
 * The decisions behind the server-verified `purchase` event (§9.5).
 *
 * Pure and dependency-free so they can be pinned by `node --test`-style unit
 * specs without a database, a queue or a collector. Three questions live here:
 * does this order belong in the shop funnel at all, which anonymous visitor does
 * it belong to, and what is its once-only key.
 */

/** Redis prefix is `forma:analytics:`; this is the rest of the key. */
export const PURCHASE_LEDGER_PREFIX = "purchase:"
/** Thirty days covers any redelivery, and the key expires on its own after that. */
export const PURCHASE_LEDGER_TTL_SECONDS = 30 * 24 * 60 * 60

/** Medusa ids are bare ULIDs; the analytics tool only needs a stable string. */
const ORDER_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

export function purchaseLedgerKeyFor(orderId: string): string {
  return `${PURCHASE_LEDGER_PREFIX}${orderId}`
}

export type PurchaseDecision =
  | {
      send: true
      orderId: string
      /** The anonymous id the consenting browser left on the cart. */
      analyticsId: string
    }
  | {
      send: false
      reason: "not-an-order" | "no-consent" | "internal-charge"
    }

/**
 * Decides whether `order.placed` is a shop purchase worth reporting.
 *
 * Two orders must be excluded, and both are invisible without this check:
 *
 * - **The commission-charge carts.** A deposit or balance checkout completes a
 *   cart too, and it carries `commission_id` in its metadata; counting it as a
 *   purchase would put portrait deposits into the shop revenue funnel, where the
 *   portrait events already report them.
 * - **Any order whose visitor never consented.** Without an id there is nothing
 *   to attribute and nothing may be sent.
 */
export function decidePurchase(input: { orderId: unknown; metadata: unknown }): PurchaseDecision {
  const { orderId, metadata } = input

  if (typeof orderId !== "string" || !ORDER_ID_PATTERN.test(orderId)) {
    return { send: false, reason: "not-an-order" }
  }

  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) {
    return { send: false, reason: "no-consent" }
  }

  const record = metadata as Record<string, unknown>

  // The commission-charge cart writes this at creation; it is never a shop sale.
  if (record.commission_id !== undefined && record.commission_id !== null) {
    return { send: false, reason: "internal-charge" }
  }

  const analyticsId = record.analytics_id
  if (typeof analyticsId !== "string" || !ANONYMOUS_ANALYTICS_ID_PATTERN.test(analyticsId)) {
    return { send: false, reason: "no-consent" }
  }

  return { send: true, orderId, analyticsId }
}
