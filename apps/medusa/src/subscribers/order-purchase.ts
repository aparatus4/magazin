import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import { sendFunnelEvent } from "../lib/analytics/umami"
import { claimPurchase } from "../lib/analytics/purchase-ledger"
import { decidePurchase } from "../lib/analytics/purchase-policy"

/**
 * The server-verified `purchase` event (§9.5).
 *
 * Counted where the order exists, not on a thank-you page: a refresh cannot
 * re-report it and a client cannot invent one. The visitor is attributed through
 * the anonymous id the storefront wrote onto the cart at the address step —
 * Medusa copies `cart.metadata` onto the order at completion — and the order id
 * is the dedupe key §9.5 names, held in a Redis ledger so a redelivered
 * `order.placed` is not a second sale.
 *
 * Two orders are deliberately not counted: the internal commission-charge carts
 * (portrait deposits, whose own events report them) and any order without a
 * consenting visitor behind it.
 *
 * Everything here is best effort. A missing row, an unreachable ledger or a
 * collector that is down is a logged code, never a throw: a subscriber that
 * throws fails delivery and the retry would re-announce an order that already
 * exists.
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

export default async function orderPurchaseSubscriber({
  event,
  container,
}: SubscriberArgs<{ id?: string }>): Promise<void> {
  try {
    const orderId = event?.data?.id
    if (typeof orderId !== "string" || orderId.length === 0) {
      logCode(container, "warn", "ANALYTICS_PURCHASE_EVENT_WITHOUT_ID")
      return
    }

    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "order",
      fields: ["id", "metadata", "sales_channel_id"],
      filters: { id: orderId },
    })

    const order = data?.[0] as { id?: string; metadata?: unknown } | undefined
    if (!order) {
      logCode(container, "warn", "ANALYTICS_PURCHASE_ORDER_UNREADABLE")
      return
    }

    const decision = decidePurchase({ orderId: order.id, metadata: order.metadata })
    if (!decision.send) {
      // `no-consent` is the common case and not worth a log line; the other two
      // are the ones an operator would want to see.
      if (decision.reason !== "no-consent") {
        logCode(container, "warn", "ANALYTICS_PURCHASE_SKIPPED", {
          order_id: decision.send ? null : orderId,
          reason: decision.reason,
        })
      }
      return
    }

    const claim = await claimPurchase(decision.orderId)
    if (claim === "replayed") return

    const result = await sendFunnelEvent({
      id: decision.analyticsId,
      funnel: { event: "purchase", data: { order_id: decision.orderId } },
    })

    if (result !== "sent") {
      logCode(container, "warn", "ANALYTICS_PURCHASE_NOT_SENT", {
        order_id: decision.orderId,
        reason: result,
        ledger: claim,
      })
    }
  } catch (error) {
    logCode(container, "warn", "ANALYTICS_PURCHASE_SUBSCRIBER_ERROR", {
      reason: error instanceof Error ? error.name : "unknown",
    })
  }
}
