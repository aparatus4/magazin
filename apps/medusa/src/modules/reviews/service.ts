import type { Context } from "@medusajs/framework/types"
import type { EntityManager } from "@medusajs/framework/mikro-orm/knex"
import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaError,
  MedusaService,
} from "@medusajs/framework/utils"

import {
  REVIEW_LIMITS,
  REVIEW_PHOTO_LIMITS,
  REVIEW_STATUSES,
  summariseRatings,
  type RatingSummary,
  type ReviewStatus,
} from "@forma/contracts/review"

import { Review } from "./models/review"
import { ReviewPhoto } from "./models/review-photo"

/* ------------------------------------------------------------------------- *
 * Row shapes
 *
 * The service factory returns untyped rows; these interfaces are this module's
 * own reading of its table, so a schema change breaks the typecheck instead of
 * silently writing `undefined`.
 * ------------------------------------------------------------------------- */

export type ReviewRow = {
  id: string
  /** Set with `line_item_id` for a catalogue review; null for a commission one. */
  order_id: string | null
  line_item_id: string | null
  /** Set for a commission review; null otherwise. */
  commission_id: string | null
  product_id: string | null
  customer_id: string
  rating: number
  title: string | null
  body: string
  status: ReviewStatus
  verified: boolean
  published_at: Date | string | null
  moderated_by: string | null
  moderation_reason: string | null
  moderated_at: Date | string | null
  created_at?: Date | string
  updated_at?: Date | string
}

/**
 * What the route proved and the module writes.
 *
 * Exactly one subject: the order-line pair, or the commission. The database says
 * the same thing in `review_subject_check`, so a caller that gets this wrong
 * fails at the insert rather than writing an orphan the public page cannot
 * describe.
 */
export type CreateReviewInput = {
  /** The order the line item belongs to; the route already proved it eligible. */
  order_id?: string | null
  line_item_id?: string | null
  /** The commission the review is about; null when it is about an order line. */
  commission_id?: string | null
  product_id: string | null
  /** From `auth_context.actor_id`, never a body field. */
  customer_id: string
  rating: number
  title?: string | null
  body: string
}

export type ModerateReviewInput = {
  id: string
  action: "publish" | "reject"
  /** The staff user id from `auth_context.actor_id`. */
  moderator_id: string
  reason?: string | null
}

export type ListReviewsInput = {
  product_id?: string | null
  status?: ReviewStatus
  limit?: number
  offset?: number
}

/**
 * A stored photo, as this module reads its own child table.
 *
 * `key` and `url` are both facts: the key is what an erasure deletes, the URL is
 * what a page renders. `content_type` is always `image/jpeg` because the stored
 * object is always the re-encoded derivative, never the upload.
 */
export type ReviewPhotoRow = {
  id: string
  review_id: string
  key: string
  url: string
  width: number
  height: number
  bytes: number
  content_type: string
  position: number
  rights_confirmed_at: Date | string
  created_at?: Date | string
}

export type CreateReviewPhotoInput = {
  review_id: string
  key: string
  url: string
  width: number
  height: number
  bytes: number
  content_type: string
  position: number
  /** Set by the route when the uploader affirmed the rights checkbox. */
  rights_confirmed_at: Date
}

const MAX_PAGE = 50
const MAX_SUMMARY_ROWS = 5000

function invalid(message: string): never {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, message)
}

function notFound(message: string): never {
  throw new MedusaError(MedusaError.Types.NOT_FOUND, message)
}

function conflict(message: string): never {
  throw new MedusaError(MedusaError.Types.CONFLICT, message)
}

/** PostgreSQL 23505, however many wrappers sit between us and the driver. */
function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const candidate = current as {
      code?: unknown
      driverError?: unknown
      cause?: unknown
    }
    if (candidate.code === "23505") return true
    current = candidate.driverError ?? candidate.cause
  }
  return false
}

/**
 * A duplicate review, however the error reaches us.
 *
 * Medusa's `dbErrorMapper` replaces a raw 23505 with a `MedusaError` whose type
 * is `invalid_data` and whose message names the table, so a driver-code check
 * alone silently misses it. Both shapes are accepted and the message test is
 * narrow to this table's create.
 */
function isDuplicateReview(error: unknown): boolean {
  if (isUniqueViolation(error)) return true
  const candidate = error as {
    __isMedusaError?: unknown
    type?: unknown
    message?: unknown
  }
  return (
    candidate?.__isMedusaError === true &&
    candidate.type === "invalid_data" &&
    typeof candidate.message === "string" &&
    /already exists/i.test(candidate.message)
  )
}

function assertRating(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 5) {
    invalid("REVIEW_RATING_INVALID")
  }
  return value
}

/** A trimmed non-empty string, or `null` — how a subject id is read. */
function nonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return trimmed.length === 0 ? null : trimmed
}

function assertBody(value: unknown): string {
  const body = typeof value === "string" ? value.trim() : ""
  if (body.length < REVIEW_LIMITS.bodyMin) invalid("REVIEW_BODY_TOO_SHORT")
  if (body.length > REVIEW_LIMITS.body) invalid("REVIEW_BODY_TOO_LONG")
  return body
}

function optionalTitle(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null
  const title = String(value).trim()
  if (title.length === 0) return null
  if (title.length > REVIEW_LIMITS.title) invalid("REVIEW_TITLE_TOO_LONG")
  return title
}

function optionalReason(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null
  const reason = String(value).trim()
  if (reason.length === 0) return null
  if (reason.length > REVIEW_LIMITS.reason) invalid("REVIEW_REASON_TOO_LONG")
  return reason
}

function pageWindow(input: { limit?: number; offset?: number }): { take: number; skip: number } {
  return {
    take: Math.min(Math.max(input.limit ?? 20, 1), MAX_PAGE),
    skip: Math.max(input.offset ?? 0, 0),
  }
}

type InjectedDependencies = {
  baseRepository: any
  reviewRepository: any
  reviewPhotoRepository: any
}

class ReviewsModuleService extends MedusaService({
  Review,
  ReviewPhoto,
}) {
  protected baseRepository_: any
  protected reviewRepository_: any
  protected reviewPhotoRepository_: any

  constructor(dependencies: InjectedDependencies) {
    super(...arguments)
    this.baseRepository_ = dependencies.baseRepository
    this.reviewRepository_ = dependencies.reviewRepository
    this.reviewPhotoRepository_ = dependencies.reviewPhotoRepository
  }

  /* --------------------------------------------------------------------- *
   * Reads
   * --------------------------------------------------------------------- */

  /** Published reviews, newest first — what a public page may show. */
  @InjectManager()
  async listPublished(
    input: ListReviewsInput = {},
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ reviews: ReviewRow[]; count: number }> {
    return await this.listByStatus_("published", input, context)
  }

  /** The moderation queue: everything not yet published, oldest first. */
  @InjectManager()
  async listForModeration(
    input: ListReviewsInput = {},
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ reviews: ReviewRow[]; count: number }> {
    return await this.listByStatus_(input.status ?? "pending", input, context)
  }

  private async listByStatus_(
    status: ReviewStatus,
    input: ListReviewsInput,
    context: Context<EntityManager>
  ): Promise<{ reviews: ReviewRow[]; count: number }> {
    const where: Record<string, unknown> = { status }
    if (typeof input.product_id === "string" && input.product_id.length > 0) {
      where.product_id = input.product_id
    }

    const { take, skip } = pageWindow(input)
    const [reviews, count] = await this.reviewRepository_.findAndCount(
      {
        where,
        options: {
          limit: take,
          offset: skip,
          orderBy: status === "published" ? { published_at: "DESC" } : { created_at: "ASC" },
        },
      },
      context
    )

    return { reviews, count }
  }

  /**
   * The rating summary for one product, from published reviews only.
   *
   * Computed on read rather than cached: a count/average over one product's
   * published rows is tiny, and a cached aggregate is the classic way a rejected
   * review stays visible in a star row after it has been removed from the list.
   */
  @InjectManager()
  async ratingSummaryForProduct(
    product_id: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<RatingSummary> {
    const rows: Array<{ rating: number }> = await this.reviewRepository_.find(
      {
        where: { product_id, status: "published" },
        options: { limit: MAX_SUMMARY_ROWS, fields: ["rating"] },
      },
      context
    )
    return summariseRatings(rows.map((row) => row.rating))
  }

  /**
   * The site-wide summary for `/reviews`: published ratings across every
   * product, no product filter. Same rule as the per-product read — computed,
   * never cached — so a rejected review disappears from the header the moment it
   * is hidden.
   *
   * Bounded at `MAX_SUMMARY_ROWS`, like the per-product read. Below that bound
   * (this catalogue: zero published rows, and a studio will not reach 5,000
   * reviews quickly) the average is exact; past it the number would describe the
   * rows the read returned rather than all of them, which is the point where this
   * belongs in a SQL aggregate instead of a row list.
   */
  @InjectManager()
  async ratingSummaryOverall(
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<RatingSummary> {
    const rows: Array<{ rating: number }> = await this.reviewRepository_.find(
      {
        where: { status: "published" },
        options: { limit: MAX_SUMMARY_ROWS, fields: ["rating"] },
      },
      context
    )
    return summariseRatings(rows.map((row) => row.rating))
  }

  /** Summaries for several products at once, for a listing page. */
  @InjectManager()
  async ratingSummariesForProducts(
    product_ids: string[],
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<Record<string, RatingSummary>> {
    const unique = [...new Set(product_ids.filter((id) => typeof id === "string" && id.length > 0))]
    const result: Record<string, RatingSummary> = {}
    for (const id of unique) result[id] = summariseRatings([])
    if (unique.length === 0) return result

    const rows: Array<{ product_id: string | null; rating: number }> =
      await this.reviewRepository_.find(
        {
          where: { product_id: { $in: unique }, status: "published" },
          options: { limit: MAX_SUMMARY_ROWS, fields: ["product_id", "rating"] },
        },
        context
      )

    const grouped: Record<string, number[]> = {}
    for (const row of rows) {
      if (!row.product_id) continue
      ;(grouped[row.product_id] ??= []).push(row.rating)
    }
    for (const id of unique) result[id] = summariseRatings(grouped[id] ?? [])
    return result
  }

  /**
   * Which line items the customer has already reviewed.
   *
   * The reply is `order_id:line_item_id` keys so the eligibility route can mark
   * a delivered line item as reviewed without a second read per order. Rejected
   * reviews count as reviewed: the customer has had their say, and the unique
   * index would refuse a resubmission anyway. A commission review has no order
   * line, so it contributes no key here — it is reported by
   * `reviewedCommissionIds` instead.
   */
  @InjectManager()
  async reviewedLineItemKeys(
    customer_id: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<Set<string>> {
    const rows: Array<{ order_id: string | null; line_item_id: string | null }> =
      await this.reviewRepository_.find(
        {
          where: { customer_id, commission_id: null },
          options: { limit: MAX_SUMMARY_ROWS, fields: ["order_id", "line_item_id"] },
        },
        context
      )
    const keys = new Set<string>()
    for (const row of rows) {
      if (!row.order_id || !row.line_item_id) continue
      keys.add(`${row.order_id}:${row.line_item_id}`)
    }
    return keys
  }

  /**
   * Which commissions the customer has already reviewed.
   *
   * The same rule as the line-item keys, one subject over: a rejected review
   * still counts, because the unique index would refuse the resubmission.
   */
  @InjectManager()
  async reviewedCommissionIds(
    customer_id: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<Set<string>> {
    const rows: Array<{ commission_id: string | null }> =
      await this.reviewRepository_.find(
        {
          where: { customer_id, commission_id: { $ne: null } },
          options: { limit: MAX_SUMMARY_ROWS, fields: ["commission_id"] },
        },
        context
      )
    const ids = new Set<string>()
    for (const row of rows) {
      if (row.commission_id) ids.add(row.commission_id)
    }
    return ids
  }

  @InjectManager()
  async retrieveReviewOrThrow(
    id: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<ReviewRow> {
    if (typeof id !== "string" || id.length === 0) notFound("REVIEW_NOT_FOUND")
    const rows: ReviewRow[] = await this.reviewRepository_.find(
      { where: { id }, options: { limit: 1 } },
      context
    )
    if (rows.length === 0) notFound("REVIEW_NOT_FOUND")
    return rows[0]
  }

  /* --------------------------------------------------------------------- *
   * Writes
   *
   * Repository writes only flush inside `@InjectTransactionManager`; a method
   * with just `@InjectManager` returns the mutated entity and silently leaves
   * the row unchanged. Every write here is public `@InjectManager` → protected
   * `@InjectTransactionManager`.
   * --------------------------------------------------------------------- */

  /**
   * Write the review the route already proved eligible.
   *
   * The duplicate catch sits on the **public** method, outside the transaction:
   * a losing concurrent insert aborts its transaction (25P02 on every statement
   * inside it), so the re-read that answers the coded 409 has to run on a usable
   * connection.
   */
  @InjectManager()
  async createReview(
    input: CreateReviewInput,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<ReviewRow> {
    try {
      return await this.createReview_(input, context)
    } catch (error) {
      if (isDuplicateReview(error)) conflict("ALREADY_REVIEWED")
      throw error
    }
  }

  @InjectTransactionManager()
  protected async createReview_(
    input: CreateReviewInput,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<ReviewRow> {
    const commissionId = nonEmpty(input.commission_id)
    const orderId = nonEmpty(input.order_id)
    const lineItemId = nonEmpty(input.line_item_id)

    // Exactly one subject. Partly redundant with `review_subject_check`, and
    // deliberately so: the constraint is the guarantee, this is the error a
    // caller can read without a database trace.
    if (commissionId) {
      if (orderId || lineItemId) invalid("REVIEW_SUBJECT_AMBIGUOUS")
    } else if (!orderId || !lineItemId) {
      invalid("REVIEW_SUBJECT_REQUIRED")
    }

    if (typeof input.customer_id !== "string" || input.customer_id.length === 0) {
      invalid("CUSTOMER_ID_REQUIRED")
    }

    const [created] = await this.reviewRepository_.create(
      [
        {
          order_id: commissionId ? null : orderId,
          line_item_id: commissionId ? null : lineItemId,
          commission_id: commissionId ?? null,
          product_id: input.product_id ?? null,
          customer_id: input.customer_id,
          rating: assertRating(input.rating),
          title: optionalTitle(input.title),
          body: assertBody(input.body),
          // Verification is derived by the caller from the order or the
          // commission; the column is written here as a fact, never read from a
          // request body.
          status: "pending",
          verified: true,
          published_at: null,
          moderated_by: null,
          moderation_reason: null,
          moderated_at: null,
        },
      ],
      context
    )

    return created
  }

  /**
   * Publish or reject a pending review.
   *
   * The `where` includes the status just read, so two staff tabs cannot publish
   * and reject the same row: the second call matches zero rows and answers
   * `REVIEW_ALREADY_MODERATED` rather than overwriting the first decision. A
   * missing id and an already-decided one are different codes on purpose — the
   * caller is staff, and "nothing to do" is not "not found".
   */
  @InjectManager()
  async moderateReview(
    input: ModerateReviewInput,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<ReviewRow> {
    return await this.moderateReview_(input, context)
  }

  @InjectTransactionManager()
  protected async moderateReview_(
    input: ModerateReviewInput,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<ReviewRow> {
    if (input.action !== "publish" && input.action !== "reject") {
      invalid("REVIEW_ACTION_INVALID")
    }
    if (typeof input.moderator_id !== "string" || input.moderator_id.length === 0) {
      invalid("MODERATOR_REQUIRED")
    }

    const current = await this.retrieveReviewOrThrow(input.id, context)
    const next: ReviewStatus = input.action === "publish" ? "published" : "rejected"
    if (current.status !== "pending") {
      if (current.status === next) return current
      conflict("REVIEW_ALREADY_MODERATED")
    }

    const now = new Date()
    const manager = context.transactionManager as EntityManager
    // @transition: status CAS
    const affected: number = await manager.nativeUpdate(
      "review",
      { id: input.id, status: "pending" },
      {
        status: next,
        published_at: next === "published" ? now : null,
        moderated_by: input.moderator_id,
        moderation_reason: optionalReason(input.reason),
        moderated_at: now,
        updated_at: now,
      }
    )

    if (affected !== 1) {
      const reread = await this.retrieveReviewOrThrow(input.id, context)
      if (reread.status === next) return reread
      conflict("REVIEW_ALREADY_MODERATED")
    }

    return await this.retrieveReviewOrThrow(input.id, context)
  }

  /* --------------------------------------------------------------------- * 
   * Photos
   *
   * The child table's rules live here too: a slot is 0..2, one row per slot,
   * and the stored object is the derivative the route produced. The route owns
   * the bytes and the storage; the module owns the rows.
   * --------------------------------------------------------------------- */

  /**
   * Every live photo for a set of reviews, in slot order.
   *
   * One query for a page of reviews: the public list asks once for the ids it is
   * about to render, rather than per card. A missing id is silence, not an error
   * — a review with no photos is the normal case.
   */
  @InjectManager()
  async listPhotosForReviews(
    review_ids: string[],
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<ReviewPhotoRow[]> {
    const ids = [
      ...new Set(
        review_ids.filter((id): id is string => typeof id === "string" && id.length > 0)
      ),
    ]
    if (ids.length === 0) return []

    return await this.reviewPhotoRepository_.find(
      {
        where: { review_id: { $in: ids } },
        options: {
          limit: ids.length * REVIEW_PHOTO_LIMITS.count,
          orderBy: { position: "ASC" },
        },
      },
      context
    )
  }

  /** How many photos a review already carries — the route's cap check. */
  @InjectManager()
  async countReviewPhotos(
    review_id: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<number> {
    const [, count] = await this.reviewPhotoRepository_.findAndCount(
      { where: { review_id } },
      context
    )
    return count
  }

  /**
   * Record one stored derivative.
   *
   * The duplicate catch sits on the public method, outside the transaction, for
   * the same reason `createReview` does: a losing concurrent insert aborts its
   * transaction, and the re-read that answers the coded conflict needs a usable
   * connection.
   */
  @InjectManager()
  async createReviewPhoto(
    input: CreateReviewPhotoInput,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<ReviewPhotoRow> {
    try {
      return await this.createReviewPhoto_(input, context)
    } catch (error) {
      if (isUniqueViolation(error) || isDuplicateReview(error)) {
        conflict("REVIEW_PHOTO_SLOT_TAKEN")
      }
      throw error
    }
  }

  @InjectTransactionManager()
  protected async createReviewPhoto_(
    input: CreateReviewPhotoInput,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<ReviewPhotoRow> {
    if (typeof input.review_id !== "string" || input.review_id.length === 0) {
      invalid("REVIEW_ID_REQUIRED")
    }
    if (typeof input.key !== "string" || input.key.length === 0) {
      invalid("REVIEW_PHOTO_KEY_REQUIRED")
    }
    if (typeof input.url !== "string" || input.url.length === 0) {
      invalid("REVIEW_PHOTO_URL_REQUIRED")
    }
    if (input.content_type !== "image/jpeg") {
      // The route always re-encodes to JPEG; anything else means the caller
      // skipped the derivative step.
      invalid("REVIEW_PHOTO_TYPE_INVALID")
    }
    if (
      typeof input.position !== "number" ||
      !Number.isInteger(input.position) ||
      input.position < 0 ||
      input.position >= REVIEW_PHOTO_LIMITS.count
    ) {
      invalid("REVIEW_PHOTO_POSITION_INVALID")
    }
    for (const dimension of [input.width, input.height]) {
      if (!Number.isInteger(dimension) || dimension < 1 || dimension > REVIEW_PHOTO_LIMITS.edge) {
        invalid("REVIEW_PHOTO_DIMENSIONS_INVALID")
      }
    }
    if (
      !Number.isInteger(input.bytes) ||
      input.bytes < 1 ||
      input.bytes > REVIEW_PHOTO_LIMITS.bytes
    ) {
      invalid("REVIEW_PHOTO_BYTES_INVALID")
    }

    const [created] = await this.reviewPhotoRepository_.create(
      [
        {
          review_id: input.review_id,
          key: input.key,
          url: input.url,
          width: input.width,
          height: input.height,
          bytes: input.bytes,
          content_type: input.content_type,
          position: input.position,
          rights_confirmed_at: input.rights_confirmed_at,
        },
      ],
      context
    )

    return created
  }

  /**
   * Remove one photo row, and answer what it was so the caller can erase the
   * object. A row that does not belong to the review is `REVIEW_PHOTO_NOT_FOUND`,
   * which is the route's own 404 either way.
   */
  @InjectManager()
  async deleteReviewPhoto(
    input: { review_id: string; photo_id: string },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<ReviewPhotoRow> {
    return await this.deleteReviewPhoto_(input, context)
  }

  @InjectTransactionManager()
  protected async deleteReviewPhoto_(
    input: { review_id: string; photo_id: string },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<ReviewPhotoRow> {
    const [row] = await this.reviewPhotoRepository_.find(
      { where: { id: input.photo_id, review_id: input.review_id }, options: { limit: 1 } },
      context
    )
    if (!row) notFound("REVIEW_PHOTO_NOT_FOUND")

    await this.reviewPhotoRepository_.delete({ id: row.id }, context)
    return row
  }

  /**
   * Remove every photo row of a review, returning the rows first so the caller
   * can erase the objects. Used when staff reject a review: the photograph must
   * not sit in a public bucket behind a page nobody will ever see.
   */
  @InjectManager()
  async deleteAllReviewPhotos(
    review_id: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<ReviewPhotoRow[]> {
    return await this.deleteAllReviewPhotos_(review_id, context)
  }

  @InjectTransactionManager()
  protected async deleteAllReviewPhotos_(
    review_id: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<ReviewPhotoRow[]> {
    const rows: ReviewPhotoRow[] = await this.reviewPhotoRepository_.find(
      { where: { review_id } },
      context
    )
    if (rows.length > 0) {
      await this.reviewPhotoRepository_.delete(
        { id: { $in: rows.map((row) => row.id) } },
        context
      )
    }
    return rows
  }
}

export default ReviewsModuleService
export { REVIEW_STATUSES }
