import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import { ensureQuoteOrderLink, findQuoteByCart } from "../lib/quotes/links"
import { resolveQuotes } from "../lib/quotes/container"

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
  level: "info" | "warn",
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
      fields: ["id", "cart.id"],
      filters: { id: orderId },
    })
    const cartId = (data?.[0] as { cart?: { id?: string } } | undefined)?.cart?.id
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
  } catch (error) {
    logCode(container, "warn", "QUOTE_ORDER_LINK_ERROR", {
      reason: error instanceof Error ? error.name : "unknown",
    })
  }
}
