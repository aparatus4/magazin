import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

import { reviewModerateSchema } from "@forma/contracts/review"

import { resolveReviews } from "../../../../../../lib/reviews/container"
import { toAdminReview } from "../../../../../../lib/reviews/dto"
import { sendReviewError } from "../../../../../../lib/reviews/http"
import { purgeRejectedReviewPhotos } from "../../../../../../lib/reviews/photo-purge"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../../lib/staff-access/require-role"
import { parseBody } from "../../../../../store/custom/commissions/validators"

/**
 * POST /admin/custom/reviews/:id/moderate — publish or reject one review.
 *
 * A customer's words reach the public page only through this call: the module
 * refuses a second decision on the same row (`REVIEW_ALREADY_MODERATED`), so two
 * staff tabs cannot publish and reject in the same second. The `action` is the
 * whole body; a submission cannot publish itself.
 *
 * Role gate: `ops|admin`, enforced by the middleware table, and the acting staff
 * user is recorded on the row.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireStaffActor(req as StaffRequest)
    const body = parseBody(reviewModerateSchema, req.body)
    const reviews = resolveReviews(req.scope)

    // `requireStaffActor` already refused a caller with no staff user id; the
    // narrow here is the type system catching up with that guarantee.
    const moderatorId = actor.id
    if (!moderatorId) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ROLE")
    }

    const reviewInput = {
      id: req.params.id,
      action: body.action,
      moderator_id: moderatorId,
      reason: body.reason ?? null,
    }

    let review
    try {
      review = await reviews.moderateReview(reviewInput)
    } catch (error) {
      // A repeat of the *same* rejection is not a conflicting decision, it is the
      // retry the purge has never had: the rejection commits first and the erase
      // follows it, so one failed object delete left a declined photograph on the
      // public bucket with no call that would ever select it again. Re-running the
      // rejection re-runs the erase; a *different* decision is still refused.
      if (body.action !== "reject") throw error
      if ((error as Error | null)?.message !== "REVIEW_ALREADY_MODERATED") throw error
      const existing = await reviews.retrieveReviewOrThrow(req.params.id)
      if (existing.status !== "rejected") throw error
      await purgeRejectedReviewPhotos(req.scope, existing.id)
      const photos = await reviews.listPhotosForReviews([existing.id])
      res.json({ review: toAdminReview(existing, photos) })
      return
    }

    // A rejection also erases the photographs: the bucket is public, and a
    // decision not to publish must take the bytes with it.
    if (body.action === "reject") {
      await purgeRejectedReviewPhotos(req.scope, review.id)
    }

    const photos =
      body.action === "publish" ? await reviews.listPhotosForReviews([review.id]) : []

    res.json({ review: toAdminReview(review, photos) })
  } catch (error) {
    sendReviewError(res, error)
  }
}
