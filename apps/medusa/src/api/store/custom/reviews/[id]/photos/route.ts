import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

import {
  REVIEW_PHOTO_LIMITS,
  reviewPhotoUploadSchema,
} from "@forma/contracts/review"

import { parseBody } from "../../../commissions/validators"
import { requireReviewCustomerActor, sendReviewError } from "../../../../../../lib/reviews/http"
import { toPublicReviewPhoto } from "../../../../../../lib/reviews/dto"
import { requirePendingOwnedReview } from "../../../../../../lib/reviews/photo-access"
import {
  decodeReviewPhoto,
  renderReviewPhoto,
} from "../../../../../../lib/reviews/photo-derivative"
import {
  putReviewPhoto,
  removeReviewPhoto,
  reviewPhotoKey,
} from "../../../../../../lib/reviews/photo-storage"
import { resolveReviews } from "../../../../../../lib/reviews/container"

/**
 * POST /store/custom/reviews/:id/photos — attach one photograph to a pending
 * review (§9.8 item 6's last clause).
 *
 * The body is JSON with a base64 payload rather than multipart: Medusa's body
 * parser is JSON-only here, one photo per call keeps the request bounded, and
 * the base64 envelope is validated by the contract before a byte is decoded. The
 * route owns the pipeline in this order — ownership, slot cap, decode, sniff,
 * re-encode, store, row — and compensates the object if the row write fails, so
 * a failed insert cannot leave unlisted bytes behind.
 *
 * What is stored is the derivative, never the upload: the original carries EXIF
 * (a phone photo has GPS) and may be a polyglot. `image/jpeg` is the only stored
 * type; the claim in `content_type` is checked against the magic bytes and then
 * discarded.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { customerId } = requireReviewCustomerActor(req)
    const body = parseBody(reviewPhotoUploadSchema, req.body)
    const review = await requirePendingOwnedReview(req.scope, customerId, req.params.id)
    const reviews = resolveReviews(req.scope)

    const existing = await reviews.countReviewPhotos(review.id)
    if (existing >= REVIEW_PHOTO_LIMITS.count) {
      throw new MedusaError(MedusaError.Types.CONFLICT, "REVIEW_PHOTO_LIMIT_REACHED")
    }

    const original = decodeReviewPhoto(body.data)
    const derivative = await renderReviewPhoto(original, body.content_type)

    const key = reviewPhotoKey(review.id)
    const url = await putReviewPhoto(key, derivative.data)

    let photo
    try {
      photo = await reviews.createReviewPhoto({
        review_id: review.id,
        key,
        url,
        width: derivative.width,
        height: derivative.height,
        bytes: derivative.bytes,
        content_type: derivative.contentType,
        position: body.position,
        rights_confirmed_at: new Date(),
      })
    } catch (error) {
      // The object exists and no row names it: erase it before answering, or the
      // bucket keeps bytes nothing can ever clean up.
      await removeReviewPhoto(key).catch(() => undefined)
      throw error
    }

    res.status(201).json({ photo: toPublicReviewPhoto(photo) })
  } catch (error) {
    sendReviewError(res, error)
  }
}
