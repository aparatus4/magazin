import type { PublicReview, PublicReviewPhoto } from "@forma/contracts/review"

import type { ReviewPhotoRow, ReviewRow } from "../../modules/reviews/service"

/**
 * Review → wire shapes.
 *
 * The public DTO is an allowlist: a field that is not named here does not leave
 * the API, so `customer_id`, `order_id` and `moderated_by` cannot leak by a
 * spread. The staff DTO is a different shape on purpose — moderation needs the
 * order reference and the decision trail, and a customer never sees either.
 *
 * Photos travel with their review in both shapes. There is no per-photo status:
 * a photo exists only on a pending or published review, and rejecting the review
 * erases it, so "the review is visible" is the only condition a photo needs.
 */

/** An ISO string, or `""` when a published row somehow has no timestamp. */
function isoString(value: Date | string | null): string | null {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === "string" && value.length > 0) return value
  return null
}

export function toPublicReviewPhoto(row: ReviewPhotoRow): PublicReviewPhoto {
  return {
    id: row.id,
    url: row.url,
    width: row.width,
    height: row.height,
  }
}

export function toPublicReview(
  row: ReviewRow,
  context: {
    author: string | null
    productHandle: string | null
    photos: ReviewPhotoRow[]
  },
): PublicReview {
  return {
    id: row.id,
    rating: row.rating,
    title: row.title,
    body: row.body,
    author: context.author,
    published_at: isoString(row.published_at) ?? "",
    // The kind travels; the commission id does not. A public page needs to know
    // whether to label this "portrait commission" or link a product, and never
    // needs a private object's identifier to do it.
    subject: row.commission_id ? "commission" : "product",
    product_id: row.product_id,
    product_handle: context.productHandle,
    photos: context.photos.map(toPublicReviewPhoto),
    verified: true,
  }
}

export type AdminReview = {
  id: string
  /** Null on a commission review; the moderator reads `commission_id` then. */
  order_id: string | null
  line_item_id: string | null
  commission_id: string | null
  product_id: string | null
  customer_id: string
  rating: number
  title: string | null
  body: string
  status: ReviewRow["status"]
  verified: boolean
  created_at: string | null
  published_at: string | null
  moderated_by: string | null
  moderation_reason: string | null
  moderated_at: string | null
  /** What the moderator has to look at before publishing. */
  photos: PublicReviewPhoto[]
}

export function toAdminReview(row: ReviewRow, photos: ReviewPhotoRow[] = []): AdminReview {
  return {
    id: row.id,
    order_id: row.order_id,
    line_item_id: row.line_item_id,
    commission_id: row.commission_id,
    product_id: row.product_id,
    customer_id: row.customer_id,
    rating: row.rating,
    title: row.title,
    body: row.body,
    status: row.status,
    verified: row.verified,
    created_at: isoString(row.created_at ?? null),
    published_at: isoString(row.published_at),
    moderated_by: row.moderated_by,
    moderation_reason: row.moderation_reason,
    moderated_at: isoString(row.moderated_at),
    photos: photos.map(toPublicReviewPhoto),
  }
}
