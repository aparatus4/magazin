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
  REVIEW_STATUSES,
  summariseRatings,
  type RatingSummary,
  type ReviewStatus,
} from "@forma/contracts/review"

import { Review } from "./models/review"

/* ------------------------------------------------------------------------- *
 * Row shapes
 *
 * The service factory returns untyped rows; these interfaces are this module's
 * own reading of its table, so a schema change breaks the typecheck instead of
 * silently writing `undefined`.
 * ------------------------------------------------------------------------- */

export type ReviewRow = {
  id: string
  order_id: string
  line_item_id: string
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

export type CreateReviewInput = {
  /** The order the line item belongs to; the route already proved it eligible. */
  order_id: string
  line_item_id: string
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
}

class ReviewsModuleService extends MedusaService({
  Review,
}) {
  protected baseRepository_: any
  protected reviewRepository_: any

  constructor(dependencies: InjectedDependencies) {
    super(...arguments)
    this.baseRepository_ = dependencies.baseRepository
    this.reviewRepository_ = dependencies.reviewRepository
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
   * The site-wide summary for `/reviews`: every published rating, no product
   * filter. Same rule as the per-product read — computed, never cached — so a
   * rejected review disappears from the header the moment it is hidden.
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
   * index would refuse a resubmission anyway.
   */
  @InjectManager()
  async reviewedLineItemKeys(
    customer_id: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<Set<string>> {
    const rows: Array<{ order_id: string; line_item_id: string }> =
      await this.reviewRepository_.find(
        {
          where: { customer_id },
          options: { limit: MAX_SUMMARY_ROWS, fields: ["order_id", "line_item_id"] },
        },
        context
      )
    return new Set(rows.map((row) => `${row.order_id}:${row.line_item_id}`))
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
    if (typeof input.order_id !== "string" || input.order_id.length === 0) {
      invalid("ORDER_ID_REQUIRED")
    }
    if (typeof input.line_item_id !== "string" || input.line_item_id.length === 0) {
      invalid("LINE_ITEM_ID_REQUIRED")
    }
    if (typeof input.customer_id !== "string" || input.customer_id.length === 0) {
      invalid("CUSTOMER_ID_REQUIRED")
    }

    const [created] = await this.reviewRepository_.create(
      [
        {
          order_id: input.order_id,
          line_item_id: input.line_item_id,
          product_id: input.product_id ?? null,
          customer_id: input.customer_id,
          rating: assertRating(input.rating),
          title: optionalTitle(input.title),
          body: assertBody(input.body),
          // Verification is derived by the caller from the order; the column is
          // written here as a fact, never read from a request body.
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
}

export default ReviewsModuleService
export { REVIEW_STATUSES }
