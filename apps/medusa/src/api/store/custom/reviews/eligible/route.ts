import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { resolveReviews } from "../../../../../lib/reviews/container"
import { requireReviewCustomerActor, sendReviewError } from "../../../../../lib/reviews/http"
import {
  listReviewableLineItems,
  productHandlesById,
} from "../../../../../lib/reviews/order-eligibility"

/**
 * GET /store/custom/reviews/eligible — what this customer may still review.
 *
 * The write path needs a delivered order line item, and the customer cannot be
 * expected to know an internal line-item id. This route is the bridge: one row
 * per reviewable line item, newest order first, each carrying the ids the POST
 * accepts plus `reviewed`, so the account page can show "Write a review" exactly
 * where a form is possible and nothing where it is not.
 *
 * A rejected review counts as reviewed — the customer has had their say, and the
 * unique index would refuse a resubmission anyway.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { customerId } = requireReviewCustomerActor(req)
    const reviews = resolveReviews(req.scope)

    const [items, reviewed] = await Promise.all([
      listReviewableLineItems(req.scope, customerId),
      reviews.reviewedLineItemKeys(customerId),
    ])

    const handles = await productHandlesById(
      req.scope,
      items.map((item) => item.product_id),
    )

    res.json({
      items: items.map((item) => ({
        order_id: item.order_id,
        order_display_id: item.order_display_id,
        order_created_at: item.order_created_at,
        line_item_id: item.line_item_id,
        product_id: item.product_id,
        product_handle: handles[item.product_id] ?? null,
        product_title: item.product_title,
        variant_title: item.variant_title,
        quantity: item.quantity,
        reviewed: reviewed.has(`${item.order_id}:${item.line_item_id}`),
      })),
    })
  } catch (error) {
    sendReviewError(res, error)
  }
}
