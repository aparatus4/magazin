import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

import { requireReviewCustomerActor, sendReviewError } from "../../../../../../../lib/reviews/http"
import { requirePendingOwnedReview } from "../../../../../../../lib/reviews/photo-access"
import { removeReviewPhoto } from "../../../../../../../lib/reviews/photo-storage"
import { resolveReviews } from "../../../../../../../lib/reviews/container"

/**
 * DELETE /store/custom/reviews/:id/photos/:photo_id — the customer removes a
 * photograph from a pending review.
 *
 * Bytes first, row second: if the object cannot be erased, the row survives and
 * the customer can retry, rather than the page pointing at a photograph that is
 * still public. A photo that is not this review's answers the same 404 as one
 * that never existed.
 */
export async function DELETE(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { customerId } = requireReviewCustomerActor(req)
    const review = await requirePendingOwnedReview(req.scope, customerId, req.params.id)
    const reviews = resolveReviews(req.scope)

    const photos = await reviews.listPhotosForReviews([review.id])
    const photo = photos.find((row) => row.id === req.params.photo_id)
    if (!photo) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "REVIEW_PHOTO_NOT_FOUND")
    }

    await removeReviewPhoto(photo.key)
    await reviews.deleteReviewPhoto({ review_id: review.id, photo_id: photo.id })

    res.json({ deleted: true })
  } catch (error) {
    sendReviewError(res, error)
  }
}
