import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import { ensureQuoteOrderLink, findQuoteByCart } from "../lib/quotes/links"
import { resolveQuotes } from "../lib/quotes/container"
import {
  evaluateQuoteOrderClaim,
  type QuoteOrderLine,
} from "../lib/quotes/order-claim"

/**
 * The Quote↔Order link, written where the order is placed (§9.7 item 2575/2576).
 *
 * The completion route writes this link synchronously so its response is
 * truthful; this subscriber is the second writer, and it is the one that covers
 * a cart completed through any other path (an admin retry, a storefront retry,
 * a future quote page that calls the native cart route). Both writers go through
 * `ensureQuoteOrderLink`, so the link is created once and a different order is
 * refused rather than overwritten.
 *
 * The quote is resolved from the Module Link table by the order's own cart, never
 * from line-item metadata: metadata is a claim the cart's writer chose, the link
 * is the association the workflows wrote.
 *
 * Everything is best effort. An ordinary shop order has no quote and is skipped
 * silently; a lookup failure is a logged code, never a throw, because a throwing
 * subscriber would fail delivery and the retry would re-announce the same order.
 */
export const config: SubscriberConfig = {
  event: ["order.placed"],
}

function logCode(
  container: SubscriberArgs["container"],
  level: "info" | "warn" | "error",
  code: string,
  fields: Record<string, string | null | undefined> = {},
): void {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const detail = Object.entries(fields)
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([key, value]) => `${key}=${value}`)
    .join(" ")
  logger[level](`${code}${detail ? ` ${detail}` : ""}`)
}

export default async function quoteOrderLinkSubscriber({
  event,
  container,
}: SubscriberArgs<{ id?: string }>): Promise<void> {
  try {
    const orderId = event?.data?.id
    if (typeof orderId !== "string" || orderId.length === 0) {
      logCode(container, "warn", "QUOTE_ORDER_LINK_WITHOUT_ORDER_ID")
      return
    }

    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "order",
      fields: [
        "id",
        "cart.id",
        "items.id",
        "items.unit_price",
        "items.quantity",
        "items.metadata",
      ],
      filters: { id: orderId },
    })
    const order = data?.[0] as
      | { cart?: { id?: string } | null; items?: QuoteOrderLine[] }
      | undefined
    const cartId = order?.cart?.id
    if (!cartId) {
      // Only the internal commission-charge carts and some imported orders have
      // no cart; neither is a quote checkout.
      return
    }

    const quoteId = await findQuoteByCart(container, cartId)
    if (!quoteId) return

    const quote = await resolveQuotes(container).retrieveQuoteOrThrow(quoteId)
    if (quote.status !== "converted") {
      // A cart linked to a quote that is not converted is schema drift, not an
      // order to associate: the conversion is the only writer of that link.
      logCode(container, "warn", "QUOTE_ORDER_LINK_NOT_CONVERTED", {
        quote_id: quoteId,
        order_id: orderId,
        status: quote.status,
      })
      return
    }

    const outcome = await ensureQuoteOrderLink(container, quote.id, orderId)
    if (outcome === "created") {
      logCode(container, "info", "QUOTE_ORDER_LINKED", {
        quote_id: quote.id,
        order_id: orderId,
      })
    }

    // §8.7.3 G10: the placed order must still carry the price the customer
    // accepted, at the revision they accepted. The link above is the authority
    // for *which* quote; the line item is only a claim, so it is checked rather
    // than believed. A mismatch is never silent: it is an error line, which the
    // redacting logger forwards to Sentry (§9.9), and the order stands — it is
    // already placed and reverting it would be worse than telling a person.
    const snapshot = quote.pricing_snapshot
    if (!snapshot) {
      logCode(container, "error", "QUOTE_ORDER_PRICE_MISMATCH", {
        quote_id: quote.id,
        order_id: orderId,
        reason: "PRICING_SNAPSHOT_MISSING",
      })
      return
    }
    const verdict = evaluateQuoteOrderClaim(
      {
        quote_id: quote.id,
        spec_revision: quote.spec_revision,
        unit_minor: snapshot.unit_minor,
      },
      order?.items ?? [],
    )
    if (!verdict.ok) {
      logCode(container, "error", "QUOTE_ORDER_PRICE_MISMATCH", {
        quote_id: quote.id,
        order_id: orderId,
        line_id: verdict.line_id,
        reason: verdict.code,
        expected_unit_minor: String(snapshot.unit_minor),
        expected_revision: String(quote.spec_revision),
      })
    }
  } catch (error) {
    logCode(container, "warn", "QUOTE_ORDER_LINK_ERROR", {
      reason: error instanceof Error ? error.name : "unknown",
    })
  }
}
