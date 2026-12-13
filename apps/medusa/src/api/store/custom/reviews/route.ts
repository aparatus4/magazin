import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { reviewSubmitBodySchema } from "@forma/contracts/review"

import { customerFirstNames } from "../../../../lib/reviews/authors"
import { resolveReviews } from "../../../../lib/reviews/container"
import { toPublicReview } from "../../../../lib/reviews/dto"
import { requireReviewCustomerActor, sendReviewError } from "../../../../lib/reviews/http"
import {
  productHandlesById,
  requireReviewableCommission,
  requireReviewableLineItem,
} from "../../../../lib/reviews/order-eligibility"
import { parseBody, parseQuery } from "../commissions/validators"
import { PublicReviewListQuerySchema } from "./validators"

/**
 * GET /store/custom/reviews — published reviews, newest first.
 *
 * Public on purpose: a product page and `/reviews` are visitor-facing. The route
 * can only ever return `published` rows (the status is not a parameter), so a
 * pending or rejected review is invisible here no matter what the query says.
 * Product handles are resolved from the Product module at read time; a review
 * whose product was deleted still renders, without a link.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const query = parseQuery(PublicReviewListQuerySchema, req.query)
    const reviews = resolveReviews(req.scope)

    const { reviews: rows, count } = await reviews.listPublished({
      product_id: query.product_id ?? null,
      limit: query.limit,
      offset: query.offset,
    })

    const [handles, names, photos] = await Promise.all([
      productHandlesById(
        req.scope,
        rows.map((row) => row.product_id).filter((id): id is string => Boolean(id)),
      ),
      customerFirstNames(
        req.scope,
        rows.map((row) => row.customer_id),
      ),
      reviews.listPhotosForReviews(rows.map((row) => row.id)),
    ])

    // One page of reviews, one photo query: grouping happens here so the DTO
    // stays a pure mapping and a review with no photos costs nothing.
    const photosByReview = new Map<string, typeof photos>()
    for (const photo of photos) {
      const list = photosByReview.get(photo.review_id) ?? []
      list.push(photo)
      photosByReview.set(photo.review_id, list)
    }

    res.json({
      reviews: rows.map((row) =>
        toPublicReview(row, {
          author: names[row.customer_id] ?? null,
          productHandle: row.product_id ? handles[row.product_id] ?? null : null,
          photos: photosByReview.get(row.id) ?? [],
        }),
      ),
      count,
      limit: query.limit ?? 20,
      offset: query.offset ?? 0,
    })
  } catch (error) {
    sendReviewError(res, error)
  }
}

/**
 * The customer's own view of a just-written review: no ids, no moderation fields.
 */
function customerReview(row: {
  id: string
  rating: number
  title: string | null
  body: string
  status: string
  created_at?: Date | string | null
}) {
  return {
    id: row.id,
    rating: row.rating,
    title: row.title,
    body: row.body,
    status: row.status,
    created_at: row.created_at ?? null,
  }
}

/**
 * POST /store/custom/reviews — write the review for one bought object.
 *
 * Two subjects, one route, and the body says which (§5.3 "Review module"):
 *
 * - an order line names `order_id` + `line_item_id`, never the product — the
 *   product is read from the order, so a review cannot be attached to something
 *   the customer did not buy;
 * - a portrait commission names `commission_id`, because a commission is priced
 *   in two charges and has no single line item to address it by.
 *
 * The contract's union refuses a body that names both (each branch is strict), so
 * "which subject" is never ambiguous. In both cases `verified` and `status` are
 * written by the module, never read from the request.
 *
 * The response is the customer's own view of what they wrote; it carries no
 * order id, no customer id and no moderation fields.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { customerId } = requireReviewCustomerActor(req)
    const body = parseBody(reviewSubmitBodySchema, req.body)
    const reviews = resolveReviews(req.scope)

    // A commission is the whole purchase, so it is named by its own id; a
    // catalogue review is named by the order line it came from.
    if ("commission_id" in body) {
      const commission = await requireReviewableCommission(req.scope, {
        customerId,
        commissionId: body.commission_id,
      })
      const review = await reviews.createReview({
        commission_id: commission.id,
        // A commission review is about a service, not a catalogue product.
        // Null is the fact that keeps it out of every product's rating band.
        product_id: null,
        customer_id: customerId,
        rating: body.rating,
        title: body.title ?? null,
        body: body.body,
      })

      res.status(201).json({ review: customerReview(review) })
      return
    }

    const { item } = await requireReviewableLineItem(req.scope, {
      customerId,
      orderId: body.order_id,
      lineItemId: body.line_item_id,
    })
    const review = await reviews.createReview({
      order_id: body.order_id,
      line_item_id: body.line_item_id,
      product_id: item.product_id,
      customer_id: customerId,
      rating: body.rating,
      title: body.title ?? null,
      body: body.body,
    })

    res.status(201).json({ review: customerReview(review) })
  } catch (error) {
    sendReviewError(res, error)
  }
}
