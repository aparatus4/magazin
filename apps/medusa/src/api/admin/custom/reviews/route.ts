import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { resolveReviews } from "../../../../lib/reviews/container"
import { toAdminReview } from "../../../../lib/reviews/dto"
import { sendReviewError } from "../../../../lib/reviews/http"
import { parseQuery } from "../../../store/custom/commissions/validators"
import { AdminReviewListQuerySchema } from "../../../store/custom/reviews/validators"

/**
 * GET /admin/custom/reviews — the moderation queue.
 *
 * Defaults to `pending`, oldest first: a review waiting a day is a customer who
 * wrote something and heard nothing. The staff shape carries the order and the
 * line item (moderation needs to see what was bought) and the decision trail;
 * it is deliberately a different DTO from the public one.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const query = parseQuery(AdminReviewListQuerySchema, req.query)
    const reviews = resolveReviews(req.scope)

    const { reviews: rows, count } = await reviews.listForModeration({
      status: query.status ?? "pending",
      limit: query.limit,
      offset: query.offset,
    })

    const photos = await reviews.listPhotosForReviews(rows.map((row) => row.id))
    const photosByReview = new Map<string, typeof photos>()
    for (const photo of photos) {
      const list = photosByReview.get(photo.review_id) ?? []
      list.push(photo)
      photosByReview.set(photo.review_id, list)
    }

    res.json({
      reviews: rows.map((row) => toAdminReview(row, photosByReview.get(row.id) ?? [])),
      count,
      limit: query.limit ?? 20,
      offset: query.offset ?? 0,
    })
  } catch (error) {
    sendReviewError(res, error)
  }
}
