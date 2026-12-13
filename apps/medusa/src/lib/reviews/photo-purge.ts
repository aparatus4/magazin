import type { MedusaContainer } from "@medusajs/framework/types"

import { resolveReviews } from "./container"
import { removeReviewPhoto } from "./photo-storage"

/**
 * Erase every photograph of a review that was rejected.
 *
 * A rejection is the one decision that must also erase bytes: the bucket is
 * public, the photo was uploaded for publication, and leaving it behind would
 * keep an image the studio declined to publish reachable through a URL the
 * customer still knows. The row survives only when its object could not be
 * erased, so the next attempt has something to work from.
 *
 * Failures are logged by photo id and a code — never the key or the URL, both of
 * which name a public object.
 */
export async function purgeRejectedReviewPhotos(
  container: MedusaContainer,
  reviewId: string,
): Promise<{ erased: number; failed: number }> {
  const reviews = resolveReviews(container)
  const rows = await reviews.listPhotosForReviews([reviewId])

  let erased = 0
  let failed = 0

  for (const row of rows) {
    try {
      await removeReviewPhoto(row.key)
      await reviews.deleteReviewPhoto({ review_id: reviewId, photo_id: row.id })
      erased += 1
    } catch {
      failed += 1
      console.error(`REVIEW_PHOTO_PURGE_FAILED photo_id=${row.id} review_id=${reviewId}`)
    }
  }

  return { erased, failed }
}
