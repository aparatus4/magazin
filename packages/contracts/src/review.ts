import { z } from "zod"

/**
 * FORMA verified reviews (§9.8 item 6, §5.3 "Review module").
 *
 * A review exists only as the record of a real purchase: the storefront never
 * accepts a `verified` flag, and the module derives it from the order line item
 * it was written against. Everything here is pure — no `server-only`, no env, no
 * clock — so the Medusa route, the storefront page and `node --test` all import
 * the same rules.
 *
 * Two structural decisions live in this file:
 *
 * 1. **A review is addressed by `(order_id, line_item_id)`, not by a product.**
 *    That pair is what makes "verified" derivable and what the unique index
 *    enforces: one review per line item, so quantity 3 does not mean three
 *    reviews and a second submission is a coded 409 rather than a duplicate.
 * 2. **The rating is an integer 1–5 and nothing else.** No half stars, no
 *    "recommends" boolean: the average is arithmetic over published reviews and
 *    the distribution is a count per star, so a value the UI cannot render must
 *    not reach the table.
 */

export const REVIEW_STATUSES = ["pending", "published", "rejected"] as const
export type ReviewStatus = (typeof REVIEW_STATUSES)[number]

/**
 * Field bounds shared by the API schema, the module and the form.
 *
 * `bodyMin` exists so an empty "good" is refused at the boundary instead of
 * published as content: a one-word review is noise on an editorial page, and the
 * customer can say more in ten characters.
 */
export const REVIEW_LIMITS = {
  title: 120,
  bodyMin: 10,
  body: 2000,
  reason: 500,
} as const

/**
 * The fulfilment states a review may be written from.
 *
 * The bar is "the object has left the studio": `shipped`/`delivered` (and their
 * partial forms) and nothing earlier. `fulfilled` alone is deliberately absent —
 * it means packing finished, not that the customer has anything to judge — and a
 * review written before shipment would be about the wait, not the piece. The
 * order must also be `completed` (placed and paid); see the store route.
 */
export const REVIEW_ELIGIBLE_FULFILLMENT = [
  "shipped",
  "partially_shipped",
  "delivered",
  "partially_delivered",
] as const
export type ReviewEligibleFulfillment = (typeof REVIEW_ELIGIBLE_FULFILLMENT)[number]

export const isReviewEligibleFulfillment = (
  value: unknown,
): value is ReviewEligibleFulfillment =>
  typeof value === "string" &&
  (REVIEW_ELIGIBLE_FULFILLMENT as readonly string[]).includes(value)

/** Medusa's store-side ids are bare ULIDs; the shape is path safety, not a prefix. */
const id = z
  .string()
  .regex(/^[A-Za-z0-9_]{1,128}$/, "must be an id")

export const reviewSubmitSchema = z.strictObject({
  order_id: id,
  line_item_id: id,
  rating: z.number().int().min(1).max(5),
  title: z.string().trim().max(REVIEW_LIMITS.title).optional(),
  body: z
    .string()
    .trim()
    .min(REVIEW_LIMITS.bodyMin)
    .max(REVIEW_LIMITS.body),
})
export type ReviewSubmitInput = z.infer<typeof reviewSubmitSchema>

/**
 * The subject a review is about.
 *
 * `product` is a catalogue line item on an order; `commission` is a portrait
 * made for the customer (§5.3 "Review module": a review may name a product *or*
 * a service). The distinction is not cosmetic — the two subjects are eligible by
 * different facts, and only the first may reach a product's rating band.
 */
export const REVIEW_SUBJECTS = ["product", "commission"] as const
export type ReviewSubject = (typeof REVIEW_SUBJECTS)[number]

/**
 * A commission review, addressed by the commission and nothing else.
 *
 * A commission is not an order line: it is the object, priced in two charges
 * (deposit and balance), each of which is its own Medusa order. Naming one of
 * them would be an arbitrary choice between two halves of the same purchase and
 * would let one piece be reviewed twice — once per charge. So the commission id
 * is the key, and `Review.commission_id` carries it with a unique index.
 *
 * Eligibility is the studio's own state machine, not the order's: a commission
 * is reviewable once it is `shipped` — the same bar as "a parcel left the
 * studio" on the order side, because both mean the customer has the object.
 */
export const commissionReviewSubmitSchema = z.strictObject({
  commission_id: id,
  rating: z.number().int().min(1).max(5),
  title: z.string().trim().max(REVIEW_LIMITS.title).optional(),
  body: z
    .string()
    .trim()
    .min(REVIEW_LIMITS.bodyMin)
    .max(REVIEW_LIMITS.body),
})
export type CommissionReviewSubmitInput = z.infer<typeof commissionReviewSubmitSchema>

/**
 * What the store route accepts: either subject, never both.
 *
 * A union of two strict objects rather than one object with three optional ids,
 * so each branch keeps its own required fields and a body naming both subjects
 * matches neither (strict refuses the other branch's keys) instead of silently
 * writing the pair it happened to parse first.
 */
export const reviewSubmitBodySchema = z.union([
  reviewSubmitSchema,
  commissionReviewSubmitSchema,
])
export type ReviewSubmitBody = z.infer<typeof reviewSubmitBodySchema>

export const reviewModerateSchema = z.strictObject({
  action: z.enum(["publish", "reject"]),
  reason: z.string().trim().max(REVIEW_LIMITS.reason).optional(),
})
export type ReviewModerateInput = z.infer<typeof reviewModerateSchema>

/**
 * Review photos — the last clause of §9.8 item 6.
 *
 * A photo is part of the review, never a separate publication: it is accepted
 * only while the review is `pending`, it becomes visible exactly when staff
 * publish the review, and a reject erases the stored object. The bounds are the
 * intake policy, kept here because the API, the storefront form and the tests
 * must agree on one number.
 *
 * `edge` is the longest side of the stored derivative. The original is never
 * kept: the server decodes, rotates, downscales and re-encodes, which is what
 * strips EXIF (a phone photo carries GPS) and refuses a polyglot file. The
 * browser's `content_type`, like its byte count, is a claim.
 */
export const REVIEW_PHOTO_LIMITS = {
  count: 3,
  bytes: 5 * 1024 * 1024,
  edge: 1600,
  types: ["image/jpeg", "image/png", "image/webp"] as const,
  /** Base64 inflates 4/3; the envelope adds a few hundred bytes. */
  body: "7mb",
} as const

export type ReviewPhotoType = (typeof REVIEW_PHOTO_LIMITS.types)[number]

export const reviewPhotoUploadSchema = z.strictObject({
  position: z.number().int().min(0).max(REVIEW_PHOTO_LIMITS.count - 1),
  /** Base64 of the original bytes; the server re-encodes and discards them. */
  data: z
    .string()
    .min(1)
    .max(Math.ceil(REVIEW_PHOTO_LIMITS.bytes / 3) * 4 + 4)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, "must be base64"),
  /** The browser's claim. Validated against the magic bytes, never trusted. */
  content_type: z.string().trim().max(64).optional(),
  /**
   * The uploader affirms they took the photograph and may publish it. A literal
   * `true`: consent is not a default, and a recorded `false`/missing is a 400.
   */
  rights: z.literal(true),
})
export type ReviewPhotoUploadInput = z.infer<typeof reviewPhotoUploadSchema>

/**
 * JPEG, PNG or WebP from the first bytes, or `null`.
 *
 * Used on both sides of the wire: the route refuses a file whose header is not
 * one of the three, and the contract tests pin the signatures. A `content_type`
 * header has no weight here.
 */
export function sniffImageType(bytes: Uint8Array): ReviewPhotoType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg"
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png"
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return "image/webp"
  }
  return null
}

export type PublicReviewPhoto = {
  id: string
  /** Absolute URL of the stored derivative. */
  url: string
  width: number
  height: number
}


/** Request-body cap for both a submission and a moderation call. */
export const REVIEW_BODY_LIMIT = 8 * 1024

/** What a public page may see. No customer id, no email, no order id. */
export type PublicReview = {
  id: string
  rating: number
  title: string | null
  body: string
  /**
   * The customer's first name when they gave one, otherwise `null`.
   *
   * `null` rather than an English string: the storefront renders its own
   * localized "Verified customer", so the API never ships copy in one language.
   */
  author: string | null
  published_at: string
  /**
   * Which kind of bought thing this review is about.
   *
   * Explicit rather than inferred from `product_id === null`: a commission id is
   * a private object, so the wire carries the kind and no id at all, and a page
   * that had to guess would one day label a deleted product as a commission.
   */
  subject: ReviewSubject
  product_id: string | null
  product_handle: string | null
  /** Published photos, in upload order. Empty when the customer attached none. */
  photos: PublicReviewPhoto[]
  /** Always true: the type cannot express an unverified review. */
  verified: true
}

export type RatingDistribution = Record<"1" | "2" | "3" | "4" | "5", number>

export type RatingSummary = {
  /** Null when there are no published reviews — never 0, which reads as "one star". */
  average: number | null
  count: number
  distribution: RatingDistribution
}

export const emptyRatingSummary = (): RatingSummary => ({
  average: null,
  count: 0,
  distribution: { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 },
})

/**
 * The one place an average is computed.
 *
 * Published ratings only; the caller passes what it selected. Rounded to one
 * decimal because a `4.333333333` beside a star row is noise, and the count
 * travels with the average so a page can say "4.3 from 7 reviews" honestly.
 */
export function summariseRatings(ratings: readonly number[]): RatingSummary {
  const summary = emptyRatingSummary()
  let total = 0

  for (const rating of ratings) {
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) continue
    summary.distribution[String(rating) as keyof RatingDistribution] += 1
    summary.count += 1
    total += rating
  }

  if (summary.count > 0) {
    summary.average = Math.round((total / summary.count) * 10) / 10
  }

  return summary
}
