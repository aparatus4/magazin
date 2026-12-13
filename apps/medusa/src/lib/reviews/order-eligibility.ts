import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"

import { resolveCommissions } from "../commissions/container"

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
 * A line item with no `product_id` is refused (`LINE_ITEM_NOT_REVIEWABLE`), and
 * so is a line the checkout wrote to carry a price adjustment rather than a
 * bought object — the quote conversion's `Setup & minimum` line inherits the
 * variant's `product_id`, so without that rule one quote order would offer two
 * reviews of the same product and the fee's review would count in its rating.
 * The two subjects a customer can review are a catalogue line item and a portrait
 * commission, and a commission is addressed by its own id — see
 * `requireReviewableCommission` below, which derives "verified" from the
 * studio's own state machine rather than from an order.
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
  "items.metadata",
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
  metadata?: Record<string, unknown> | null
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

/**
 * A line the checkout wrote to carry a price adjustment, not a bought object.
 *
 * The quote conversion adds the studio's per-order setup/minimum fee as its own
 * line so the cart total reproduces the accepted snapshot (D-74), and it marks
 * that line with `metadata.quote_adjustment_for`. Because the line is built from
 * the quote's variant it inherits the product's `id`, so without this rule one
 * quote order would offer the product twice — once as the piece, once as
 * "Setup & minimum" — and a review of the fee would be counted in the product's
 * rating. The marker is written by our own conversion and copied onto the order
 * line by `prepareLineItemData`; it is never read from a request.
 */
function isPricingAdjustment(item: OrderItemRow): boolean {
  const marker = item.metadata?.quote_adjustment_for
  return typeof marker === "string" && marker.length > 0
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
  // Two separate guards, not one predicate: the first narrows `product_id` to a
  // string for every caller, the second refuses a fee line that carries one.
  if (!item.product_id) notEligible("LINE_ITEM_NOT_REVIEWABLE")
  if (isPricingAdjustment(item)) notEligible("LINE_ITEM_NOT_REVIEWABLE")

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
      if (!item.product_id || isPricingAdjustment(item)) continue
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

/* ------------------------------------------------------------------------- *
 * Commissions — the second subject a review may name (§5.3 "Review module").
 *
 * A commission is the flagship purchase and it is not an order line: it is
 * priced in two charges, each its own Medusa order, so there is no single line
 * item to address it by. Eligibility therefore comes from the studio's own state
 * machine — and the bar is the same fact as the order rule, expressed the way
 * the commission module expresses it: `shipped` means the piece has left the
 * studio. `finishing` and `balance_pending` are production states; a review
 * written there would be about the wait.
 *
 * The id is verified against the owner *before* the state, so a foreign
 * commission and a missing one answer one byte-identical 404 and ids stay
 * useless as an existence oracle.
 * ------------------------------------------------------------------------- */

/** The only commission state a review may be written from. */
export const REVIEWABLE_COMMISSION_STATUS = "shipped" as const

/** A customer's commission list is a page, not an export. */
const COMMISSION_SCAN_LIMIT = 50

export type ReviewableCommission = {
  commission_id: string
  /** The studio's own stage, so the account page can say what it is. */
  status: string
  subject_type: string
  style_key: string
  /** ISO date, so the list orders without a second read. */
  created_at: string | null
}

function commissionNotFound(): never {
  throw new MedusaError(MedusaError.Types.NOT_FOUND, "COMMISSION_NOT_FOUND")
}

/**
 * Paired with the timestamps Medusa adds to every row.
 *
 * `CommissionRow` describes the module's own columns and omits the implicit
 * `created_at`/`updated_at`; the DTO layer widens the same way, so this follows
 * that convention rather than casting at the call site.
 */
type WithTimestamps<T> = T & { created_at?: Date | string | null }

/** Every commission the customer may still review, newest first. */
export async function listReviewableCommissions(
  container: MedusaContainer,
  customerId: string,
): Promise<ReviewableCommission[]> {
  const commissions = resolveCommissions(container)
  const { commissions: rows } = await commissions.listCommissionsForOwner(customerId, {
    limit: COMMISSION_SCAN_LIMIT,
  })

  return rows
    .filter((row) => row.status === REVIEWABLE_COMMISSION_STATUS)
    .map((row: WithTimestamps<(typeof rows)[number]>) => ({
      commission_id: row.id,
      status: row.status,
      subject_type: row.subject_type,
      style_key: row.style_key,
      created_at: row.created_at ? new Date(row.created_at).toISOString() : null,
    }))
}

/**
 * The commission the caller is allowed to review, or a coded refusal.
 *
 * Returns the row rather than a projection because the route needs only its id
 * and owner, both of which were just checked.
 */
export async function requireReviewableCommission(
  container: MedusaContainer,
  input: { customerId: string; commissionId: string },
): Promise<{ id: string; status: string }> {
  const commissions = resolveCommissions(container)

  let commission: { id: string; owner_customer_id: string; status: string }
  try {
    commission = await commissions.retrieveCommissionOrThrow(input.commissionId)
  } catch (error) {
    // The module's own not-found is the answer this path wants. Anything else —
    // a dropped connection, a bad query — is a real fault and must not be
    // dressed up as "you never bought this".
    const candidate = error as { type?: unknown; code?: unknown }
    if (candidate?.type === MedusaError.Types.NOT_FOUND || candidate?.code === "COMMISSION_NOT_FOUND") {
      commissionNotFound()
    }
    throw error
  }

  if (!commission || commission.owner_customer_id !== input.customerId) {
    commissionNotFound()
  }
  if (commission.status !== REVIEWABLE_COMMISSION_STATUS) {
    notEligible("COMMISSION_NOT_ELIGIBLE")
  }

  return { id: commission.id, status: commission.status }
}
