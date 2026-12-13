import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import { isEmailTransportConfigured } from "../lib/env"
import {
  REVIEW_REQUEST_EVENT,
  buildReviewRequestUrl,
  decideReviewRequest,
  reviewRequestOrigin,
  sendReviewRequest,
} from "../lib/reviews/notifications"

/**
 * The review-request email (§9.8 item 11).
 *
 * `shipment.created` is emitted by `createOrderShipmentWorkflow` after the parcel
 * is registered, and its payload carries the **fulfillment id** (the "shipment"
 * is the fulfilment with `shipped_at` set), so the order is resolved through the
 * order↔fulfillment link — a nested graph filter, because the dotted form
 * (`"fulfillments.id"`) does not compile into a working query.
 *
 * Best effort by design, like every other notification subscriber: a missing
 * recipient, an internal-charge order, an unparseable payload or an absent
 * transport is a logged code, never a throw. A subscriber that throws fails
 * delivery, and the retry would re-announce a shipment that already happened.
 * The dedupe key lives on the notification row, so a redelivery is cheap.
 */
export const config: SubscriberConfig = {
  event: [REVIEW_REQUEST_EVENT],
}

type ShipmentPayload = {
  id?: unknown
  no_notification?: unknown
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

export default async function reviewRequestSubscriber({
  event,
  container,
}: SubscriberArgs<ShipmentPayload>): Promise<void> {
  try {
    const payload = (event?.data ?? {}) as ShipmentPayload
    const fulfillmentId = payload.id

    if (typeof fulfillmentId !== "string" || fulfillmentId.length === 0) {
      logCode(container, "warn", "REVIEW_REQUEST_WITHOUT_FULFILLMENT")
      return
    }

    if (
      !isEmailTransportConfigured({
        RESEND_API_KEY: process.env.RESEND_API_KEY,
        RESEND_FROM: process.env.RESEND_FROM,
      })
    ) {
      logCode(container, "info", "REVIEW_REQUEST_TRANSPORT_NOT_CONFIGURED", {
        fulfillment_id: fulfillmentId,
      })
      return
    }

    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = (await query.graph({
      entity: "order",
      fields: ["id", "email", "display_id", "metadata", "items.product_id"],
      filters: { fulfillments: { id: fulfillmentId } },
      pagination: { take: 1 },
    })) as {
      data: Array<{
        id: string
        email?: string | null
        display_id?: number | null
        metadata?: unknown
        items?: Array<{ product_id?: string | null }> | null
      }>
    }

    const order = data?.[0] ?? null
    const decision = decideReviewRequest({
      fulfillmentId,
      noNotification: payload.no_notification,
      order,
    })

    if (!decision.send) {
      if (decision.reason !== "no-recipient") {
        logCode(container, "info", "REVIEW_REQUEST_SKIPPED", {
          fulfillment_id: fulfillmentId,
          order_id: order?.id ?? null,
          reason: decision.reason,
        })
      }
      return
    }

    const origin = reviewRequestOrigin(process.env.STORE_CORS)
    if (!origin) {
      logCode(container, "warn", "REVIEW_REQUEST_ORIGIN_NOT_CONFIGURED", {
        order_id: order!.id,
      })
      return
    }

    const sent = await sendReviewRequest(container, {
      to: order!.email as string,
      order_id: order!.id,
      order_ref: String(order!.display_id ?? order!.id),
      review_url: buildReviewRequestUrl(origin, order!.id),
    })

    logCode(container, "info", "REVIEW_REQUEST_SENT", {
      order_id: order!.id,
      notification_id: sent.id,
      deduplicated: String(sent.deduplicated),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logCode(container, "warn", "REVIEW_REQUEST_FAILED", { detail: message.slice(0, 120) })
  }
}
