import type { MedusaContainer } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"

import { readStorefrontOrigin } from "../commissions/notifications/policy"

/**
 * The review-request email (§9.8 item 11).
 *
 * One request per order, sent after a shipment exists, and deduplicated by the
 * Notification module's own `idempotency_key` — the same mechanism the commission
 * and quote moments use, so a redelivered `shipment.created` (or a second parcel
 * from a split order) cannot ask twice.
 *
 * The link is the account order page, not the public reviews page: a review needs
 * a delivered line item, and the form there is the only place that knows which
 * ones are eligible. The customer is asked once, and the page decides what to
 * show.
 */

export const REVIEW_REQUEST_TEMPLATE = "review-request-template"

/** The fulfilment-side event that fires when a parcel is marked shipped. */
export const REVIEW_REQUEST_EVENT = "shipment.created"

/** One key per order: a second shipment does not send a second request. */
export function reviewRequestKey(orderId: string): string {
  return `review-request:${orderId}`
}

/** `/ro` is the default locale (§4.6); the form lives behind the account. */
export function buildReviewRequestUrl(origin: string, orderId: string): string {
  return `${origin.replace(/\/+$/, "")}/ro/account/orders/${encodeURIComponent(orderId)}`
}

/** The storefront origin from `STORE_CORS`, or null when it is unset/invalid. */
export function reviewRequestOrigin(storeCors: string | undefined): string | null {
  return readStorefrontOrigin(storeCors)
}

export type SendReviewRequestInput = {
  to: string
  order_id: string
  order_ref: string
  review_url: string
  /** `feed` is the local provider the verifier proves the path with. */
  channel?: string
  receiver_id?: string | null
}

export type SentReviewRequest = {
  id: string
  template: string
  idempotency_key: string
  status: string
  /** True when the key already existed and nothing was sent this time. */
  deduplicated: boolean
}

export async function sendReviewRequest(
  container: MedusaContainer,
  input: SendReviewRequestInput,
): Promise<SentReviewRequest> {
  const notificationService = container.resolve(Modules.NOTIFICATION)
  const idempotencyKey = reviewRequestKey(input.order_id)

  const notification = (await notificationService.createNotifications({
    to: input.to,
    channel: input.channel ?? "email",
    template: REVIEW_REQUEST_TEMPLATE,
    data: {
      order_ref: input.order_ref,
      review_url: input.review_url,
    },
    trigger_type: REVIEW_REQUEST_EVENT,
    resource_id: input.order_id,
    resource_type: "order",
    receiver_id: input.receiver_id ?? null,
    idempotency_key: idempotencyKey,
  })) as { id: string; status: string } | null

  if (notification?.id) {
    return {
      id: notification.id,
      template: REVIEW_REQUEST_TEMPLATE,
      idempotency_key: idempotencyKey,
      status: notification.status,
      deduplicated: false,
    }
  }

  // A dedupe hit creates no row and returns nothing at all; re-read the winner so
  // the caller can report "already asked" instead of a failure it did not have.
  const query = container.resolve("query") as {
    graph: (input: unknown) => Promise<{ data: Array<{ id: string; status: string }> }>
  }
  const { data } = await query.graph({
    entity: "notification",
    fields: ["id", "status"],
    filters: { idempotency_key: idempotencyKey },
  })

  return {
    id: data[0]?.id ?? "",
    template: REVIEW_REQUEST_TEMPLATE,
    idempotency_key: idempotencyKey,
    status: data[0]?.status ?? "unknown",
    deduplicated: true,
  }
}

/** Issued ids are bare ULIDs behind a prefix; the shape is path safety. */
const ID_PATTERN = /^[A-Za-z0-9_]{1,128}$/

export type ReviewRequestOrder = {
  email?: string | null
  metadata?: unknown
  items?: Array<{ product_id?: string | null }> | null
}

export type ReviewRequestDecision =
  | { send: true }
  | {
      send: false
      reason:
        | "not-a-fulfillment"
        | "notified-disabled"
        | "no-order"
        | "no-recipient"
        | "internal-charge"
        | "nothing-reviewable"
    }

/**
 * The send decision, pure so the verifier can pin every refusal.
 *
 * The four refusals that matter: a staff member who chose not to notify, an order
 * with no email, a commission-charge order (a portrait deposit is not a shop
 * purchase and its review path is a different, unbuilt feature), and an order
 * whose line items carry no product id — a review has to point at something.
 */
export function decideReviewRequest(input: {
  fulfillmentId: unknown
  noNotification: unknown
  order: ReviewRequestOrder | null
}): ReviewRequestDecision {
  const fulfillmentId = input.fulfillmentId
  if (typeof fulfillmentId !== "string" || !ID_PATTERN.test(fulfillmentId)) {
    return { send: false, reason: "not-a-fulfillment" }
  }
  if (input.noNotification === true) return { send: false, reason: "notified-disabled" }

  const order = input.order
  if (!order) return { send: false, reason: "no-order" }

  const email = typeof order.email === "string" ? order.email.trim() : ""
  if (!email || !email.includes("@")) return { send: false, reason: "no-recipient" }

  const metadata =
    typeof order.metadata === "object" && order.metadata !== null && !Array.isArray(order.metadata)
      ? (order.metadata as Record<string, unknown>)
      : {}
  if (metadata.commission_id !== undefined && metadata.commission_id !== null) {
    return { send: false, reason: "internal-charge" }
  }

  const reviewable = (order.items ?? []).some(
    (item) => typeof item.product_id === "string" && item.product_id.length > 0,
  )
  if (!reviewable) return { send: false, reason: "nothing-reviewable" }

  return { send: true }
}
