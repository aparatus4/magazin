import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"

/**
 * Which order line items a customer may review, and nothing else.
 *
 * The review module never asks the Order module anything; this file is where
 * "verified" is derived, before a row exists:
 *
 * 1. the order must belong to the signed-in customer (a foreign order answers
 *    the same coded 404 as a missing one, so ids are not an existence oracle);
 * 2. the order must be `completed` — placed and paid, not a draft or a
 *    cancelled one;
 * 3. the fulfilment must be `shipped`/`delivered` (or a partial form), because a
 *    review written before the piece leaves the studio is about the wait.
 *
 * A line item with no `product_id` cannot be reviewed through this path: the
 * service works and portrait commissions attach reviews differently, and neither
 * is built yet.
 */

/**
 * Note what is **not** here: `fulfillment_status`.
 *
 * Medusa 2.23 has no such column and `query.graph` does not compute it — the
 * field exists on the API DTO and comes back `undefined` from both the graph and
 * a module `retrieveOrder`. A read that trusted it would call every order
 * unshipped. The honest source is the `fulfillments` relation: a fulfilment row
 * with `shipped_at` or `delivered_at` set is a parcel that left the studio.
 */
const ORDER_FIELDS = [
  "id",
  "display_id",
  "status",
  "customer_id",
  "created_at",
  "items.id",
  "items.product_id",
  "items.product_title",
  "items.variant_title",
  "items.quantity",
  "fulfillments.id",
  "fulfillments.shipped_at",
  "fulfillments.delivered_at",
  "fulfillments.canceled_at",
]

/** Newest first, bounded: a customer's order list is a page, not an export. */
const ORDER_SCAN_LIMIT = 50

type OrderItemRow = {
  id: string
  product_id: string | null
  product_title: string | null
  variant_title: string | null
  quantity: number | null
}

type OrderFulfillmentRow = {
  id: string
  shipped_at: string | null
  delivered_at: string | null
  canceled_at: string | null
}

type OrderRow = {
  id: string
  display_id: number | null
  status: string | null
  customer_id: string | null
  created_at: string | null
  items: OrderItemRow[] | null
  fulfillments: OrderFulfillmentRow[] | null
}

export type ReviewableLineItem = {
  order_id: string
  order_display_id: number | null
  /** ISO date, so the storefront can order the list without a second read. */
  order_created_at: string | null
  line_item_id: string
  product_id: string
  product_title: string
  variant_title: string | null
  quantity: number
}

function notFound(): never {
  throw new MedusaError(MedusaError.Types.NOT_FOUND, "ORDER_NOT_FOUND")
}

function notEligible(code: string): never {
  throw new MedusaError(MedusaError.Types.CONFLICT, code)
}

async function readOrders(
  container: MedusaContainer,
  customerId: string,
  orderId?: string,
): Promise<OrderRow[]> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const filters: Record<string, unknown> = { customer_id: customerId }
  if (orderId) filters.id = orderId

  const { data } = (await query.graph({
    entity: "order",
    fields: ORDER_FIELDS,
    filters,
    pagination: orderId
      ? { take: 1 }
      : { take: ORDER_SCAN_LIMIT, order: { created_at: "DESC" } },
  })) as unknown as { data: OrderRow[] }

  return Array.isArray(data) ? data : []
}

/** True when the order itself is in a state a review may be written from. */
function orderIsReviewable(order: OrderRow): boolean {
  if (order.status !== "completed") return false

  // A fulfilled-but-unshipped order is not reviewable: "packed" is not "in the
  // customer's hands", and a review written now is about the wait.
  return (order.fulfillments ?? []).some(
    (fulfillment) =>
      !fulfillment.canceled_at && Boolean(fulfillment.shipped_at ?? fulfillment.delivered_at),
  )
}

/**
 * The order line item the caller is allowed to review, or a coded refusal.
 *
 * `product_id` comes from the order item, never the request body: a customer
 * cannot attach a review written against order A to product B.
 */
export async function requireReviewableLineItem(
  container: MedusaContainer,
  input: { customerId: string; orderId: string; lineItemId: string },
): Promise<{ order: OrderRow; item: OrderItemRow }> {
  const orders = await readOrders(container, input.customerId, input.orderId)
  const order = orders[0]
  if (!order) notFound()

  const item = (order.items ?? []).find((candidate) => candidate.id === input.lineItemId)
  if (!item) notFound()

  if (!orderIsReviewable(order)) notEligible("ORDER_NOT_ELIGIBLE")
  if (!item.product_id) notEligible("LINE_ITEM_NOT_REVIEWABLE")

  return { order, item }
}

/** Every line item the customer may still review, newest order first. */
export async function listReviewableLineItems(
  container: MedusaContainer,
  customerId: string,
): Promise<ReviewableLineItem[]> {
  const orders = await readOrders(container, customerId)
  const rows: ReviewableLineItem[] = []

  for (const order of orders) {
    if (!orderIsReviewable(order)) continue
    for (const item of order.items ?? []) {
      if (!item.product_id) continue
      rows.push({
        order_id: order.id,
        order_display_id: order.display_id,
        order_created_at: order.created_at,
        line_item_id: item.id,
        product_id: item.product_id,
        product_title: item.product_title ?? "",
        variant_title: item.variant_title,
        quantity: item.quantity ?? 1,
      })
    }
  }

  return rows
}

/**
 * Product handles for a set of ids, resolved at read time.
 *
 * A handle is a catalogue detail that can change, so it is never stored on the
 * review row; the read path asks the Product module and a missing product simply
 * yields no handle (the review still renders, without a link).
 */
export async function productHandlesById(
  container: MedusaContainer,
  productIds: string[],
): Promise<Record<string, string>> {
  const unique = [...new Set(productIds.filter((id) => typeof id === "string" && id.length > 0))]
  if (unique.length === 0) return {}

  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = (await query.graph({
    entity: "product",
    fields: ["id", "handle"],
    filters: { id: unique },
  })) as { data: Array<{ id: string; handle: string | null }> }

  const handles: Record<string, string> = {}
  for (const product of data ?? []) {
    if (product.handle) handles[product.id] = product.handle
  }
  return handles
}
