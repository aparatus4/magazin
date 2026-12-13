import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { resolveReviews } from "../../../../../lib/reviews/container"
import { requireReviewCustomerActor, sendReviewError } from "../../../../../lib/reviews/http"
import {
  listReviewableCommissions,
  listReviewableLineItems,
  productHandlesById,
} from "../../../../../lib/reviews/order-eligibility"

/**
 * GET /store/custom/reviews/eligible — what this customer may still review.
 *
 * Two subjects, one reply (§5.3 "Review module"): a delivered catalogue line
 * item, and a portrait commission the studio has shipped. A commission is not an
 * order line — it is priced in two charges, each its own order — so it is
 * addressed by its own id and reported under its own key rather than being
 * shoehorned into `items` with a null product.
 *
 * The write path needs an id the customer never sees, which is why this read
 * exists: one row per reviewable object, each carrying the ids the POST accepts
 * plus `reviewed`, so an account page can show "Write a review" exactly where a
 * form is possible and nothing where it is not.
 *
 * A rejected review counts as reviewed — the customer has had their say, and the
 * unique index would refuse a resubmission anyway.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { customerId } = requireReviewCustomerActor(req)
    const reviews = resolveReviews(req.scope)

    const [items, commissions, reviewed, reviewedCommissions] = await Promise.all([
      listReviewableLineItems(req.scope, customerId),
      listReviewableCommissions(req.scope, customerId),
      reviews.reviewedLineItemKeys(customerId),
      reviews.reviewedCommissionIds(customerId),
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
      commissions: commissions.map((commission) => ({
        commission_id: commission.commission_id,
        status: commission.status,
        subject_type: commission.subject_type,
        style_key: commission.style_key,
        created_at: commission.created_at,
        reviewed: reviewedCommissions.has(commission.commission_id),
      })),
    })
  } catch (error) {
    sendReviewError(res, error)
  }
}
