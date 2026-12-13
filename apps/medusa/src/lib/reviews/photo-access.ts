import type { MedusaContainer } from "@medusajs/framework/types"
import { MedusaError } from "@medusajs/framework/utils"

import type { ReviewRow } from "../../modules/reviews/service"
import { resolveReviews } from "./container"

/**
 * The one gate a photo route passes before it reads a byte.
 *
 * Ownership and existence answer the **same** coded 404, like every other
 * customer route in this codebase: a foreign review id must not be an oracle for
 * "this review exists". Status is a separate refusal because the caller is the
 * owner: photos are accepted while the review is pending, and once staff have
 * decided, the photograph set is closed — publishing a review must not be a way
 * to add unmoderated images to a live page.
 */
export async function requirePendingOwnedReview(
  container: MedusaContainer,
  customerId: string,
  reviewId: string,
): Promise<ReviewRow> {
  if (typeof reviewId !== "string" || reviewId.length === 0) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "REVIEW_NOT_FOUND")
  }

  let review: ReviewRow
  try {
    review = await resolveReviews(container).retrieveReviewOrThrow(reviewId)
  } catch (error) {
    // A missing row and a foreign row are indistinguishable to the caller. A
    // third kind of failure is not: a dropped connection or a bad query is a
    // backend fault, and dressing it as "this review does not exist" reports an
    // outage as a normal refusal (the same distinction `order-eligibility.ts`
    // keeps for the commission lookup).
    const candidate = error as { type?: unknown; code?: unknown }
    const missing =
      candidate?.type === MedusaError.Types.NOT_FOUND || candidate?.code === "REVIEW_NOT_FOUND"
    if (!missing) throw error
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "REVIEW_NOT_FOUND")
  }

  if (review.customer_id !== customerId) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "REVIEW_NOT_FOUND")
  }

  if (review.status !== "pending") {
    throw new MedusaError(MedusaError.Types.CONFLICT, "REVIEW_PHOTO_LOCKED")
  }

  return review
}
