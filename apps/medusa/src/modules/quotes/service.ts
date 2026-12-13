import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaError,
  MedusaService,
} from "@medusajs/framework/utils"
import type { Context } from "@medusajs/framework/types"
import type { EntityManager } from "@medusajs/framework/mikro-orm/knex"

import type { StaffRole } from "@forma/contracts/commission"
import {
  MESH_REVIEW_REASONS,
  type MeshReviewReason,
} from "@forma/contracts/mesh-analysis"
import {
  QUOTE_INTAKE_MAX_BYTES,
  QUOTE_MAX_PARSE_ATTEMPTS,
  QUOTE_TRANSITIONS,
  QuotePriceSnapshotSchema,
  canonicalModelContentType,
  isQuoteTransitionAllowed,
  type QuoteAssetState,
  type QuoteMeshExtension,
  type QuotePriceSnapshot,
  type QuoteStatus,
} from "@forma/contracts/quote"

import { Quote } from "./models/quote"
import { QuoteAnalysis } from "./models/quote-analysis"
import { QuoteAsset } from "./models/quote-asset"
import { QuoteEvent } from "./models/quote-event"
import { quoteSnapshotSha256, digestsMatch } from "../../lib/quotes/snapshot"
import { verifyQuoteSnapshot } from "./pricing"

/* ------------------------------------------------------------------------- *
 * Row shapes
 *
 * The service factory returns untyped rows; these interfaces are the module's
 * own reading of its tables. Every field the code writes is declared here so a
 * schema change breaks the typecheck instead of writing `undefined`.
 * ------------------------------------------------------------------------- */

export type QuoteRow = {
  id: string
  owner_customer_id: string
  status: QuoteStatus
  process_key: string
  material_key: string
  finish_key: string
  quantity: number
  infill_percent: number | null
  layer_height_mm: number | null
  customer_notes: string | null
  aggregate_version: number
  spec_revision: number
  currency_code: string
  total_minor: number | null
  pricing_version: string | null
  pricing_snapshot: QuotePriceSnapshot | null
  snapshot_sha256: string | null
  assigned_staff_user_id: string | null
  idempotency_key: string | null
  expires_at: Date | null
  accepted_at: Date | null
  converted_at: Date | null
  created_at: Date
  updated_at: Date
}

export type QuoteAssetRow = {
  id: string
  quote_id: string
  public_asset_id: string
  role: "model"
  spec_revision: number
  original_filename: string
  extension: QuoteMeshExtension
  declared_content_type: string
  staging_key: string | null
  quarantine_key: string | null
  claimed_byte_size: number
  byte_size: number | null
  client_sha256_claim: string | null
  sha256: string | null
  state: QuoteAssetState
  intent_expires_at: Date | null
  finalized_at: Date | null
  retention_deadline: Date | null
  sign_count: number
  finalize_attempt_count: number
  parse_attempt_count: number
  analysis_job_id: string | null
  virus_scan_state: "pending" | "clean" | "infected" | "error"
  virus_scanner_version: string | null
  virus_scan_completed_at: Date | null
  created_at: Date
}

export type QuoteAnalysisRow = {
  id: string
  job_id: string
  input_sha256: string
  spec_revision: number
  schema_version: number
  parser_version: string
  analysis_state: "valid" | "review_required" | "rejected"
  unit: string | null
  bounds_x_mm: number | null
  bounds_y_mm: number | null
  bounds_z_mm: number | null
  volume_mm3: number | null
  vertex_count: number | null
  triangle_count: number | null
  component_count: number | null
  watertight: boolean | null
  manifold: boolean | null
  review_reasons: MeshReviewReason[] | null
  rejection_reason: string | null
  completed_at: Date
  created_at: Date
}

export type QuoteEventRow = {
  id: string
  quote_id: string
  event_type: string
  actor_type: "customer" | "user" | "system" | "worker"
  actor_id: string | null
  from_status: string | null
  to_status: string | null
  public_message: string | null
  /** Staff-only note; never part of the customer projection (item 2577). */
  private_note: string | null
  aggregate_version: number
  spec_revision: number
  occurred_at: Date
  created_at: Date
}

/* ------------------------------------------------------------------------- *
 * Actor and guards (§9.7 item 2561, §8.7.3 G3)
 * ------------------------------------------------------------------------- */

/** Derived from the authenticated context, never from a request body. */
export type QuoteActor = {
  kind: "customer" | "user" | "system" | "worker"
  id: string | null
  roles: StaffRole[]
}

type TransitionGuard = {
  actors: QuoteActor["kind"][]
  roles?: StaffRole[]
}

/**
 * One entry per edge in `QUOTE_TRANSITIONS`; the module refuses to run an edge
 * the table has no guard for. Roles are what a *user* must hold; customers and
 * system actors are identified by kind, and a customer-driven edge additionally
 * checks ownership before the status comparison so a foreign caller cannot use
 * `STALE_STATE` as an existence oracle.
 */
export const QUOTE_TRANSITION_GUARDS: Record<string, TransitionGuard> = {
  "draft>upload_pending": { actors: ["customer"] },
  "draft>cancelled": { actors: ["user"], roles: ["finance", "admin"] },
  "upload_pending>quarantined": { actors: ["system", "worker"] },
  "upload_pending>cancelled": { actors: ["user"], roles: ["finance", "admin"] },
  "quarantined>processing": { actors: ["system", "worker"] },
  "quarantined>rejected": { actors: ["system", "worker"] },
  "quarantined>cancelled": { actors: ["user"], roles: ["finance", "admin"] },
  "processing>review_required": {
    actors: ["user", "system", "worker"],
    roles: ["ops", "admin"],
  },
  "processing>estimated": { actors: ["system", "worker"] },
  "processing>rejected": { actors: ["system", "worker"] },
  "processing>cancelled": { actors: ["user"], roles: ["finance", "admin"] },
  "review_required>estimated": { actors: ["user"], roles: ["finance", "admin"] },
  "review_required>upload_pending": { actors: ["customer"] },
  "review_required>sent": { actors: ["user"], roles: ["finance", "admin"] },
  "review_required>rejected": { actors: ["user"], roles: ["ops", "admin"] },
  "review_required>cancelled": { actors: ["user"], roles: ["finance", "admin"] },
  "estimated>upload_pending": { actors: ["customer"] },
  "estimated>sent": { actors: ["user"], roles: ["finance", "admin"] },
  "estimated>review_required": {
    actors: ["user", "system", "worker"],
    roles: ["ops", "admin"],
  },
  "estimated>cancelled": { actors: ["user"], roles: ["finance", "admin"] },
  "sent>accepted": { actors: ["customer"] },
  "sent>expired": { actors: ["system"] },
  "sent>cancelled": { actors: ["user"], roles: ["finance", "admin"] },
  "accepted>converted": { actors: ["customer"] },
  "accepted>cancelled": { actors: ["user"], roles: ["finance", "admin"] },
}

function conflict(code: string): never {
  throw new MedusaError(MedusaError.Types.CONFLICT, code)
}

function notFound(code: string): never {
  throw new MedusaError(MedusaError.Types.NOT_FOUND, code)
}

function invalid(code: string): never {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, code)
}

function notAllowed(code: string): never {
  throw new MedusaError(MedusaError.Types.NOT_ALLOWED, code)
}

/**
 * Review reasons are a set of allowlisted codes, stored in the same order the
 * contract declares (§9.7 item 2574).
 *
 * The worker's document is already validated against that enum, so this is not
 * a second gate — it is what makes the stored column canonical: no duplicates,
 * no parser-chosen order, and an empty list becomes `null` rather than `[]`,
 * so "no reason recorded" and "a reason was recorded as nothing" cannot look
 * different in the database.
 */
function normalizeReviewReasons(
  reasons: string[] | null | undefined,
): MeshReviewReason[] | null {
  if (!reasons || reasons.length === 0) return null
  const present = new Set(reasons)
  const ordered = MESH_REVIEW_REASONS.filter((reason) => present.has(reason))
  return ordered.length > 0 ? [...ordered] : null
}

const TERMINAL_QUOTE_STATUSES: QuoteStatus[] = [
  "converted",
  "expired",
  "cancelled",
  "rejected",
]

/** Statuses a customer may still replace the model in (never a sent price). */
const REPLACEABLE_STATUSES: QuoteStatus[] = [
  "draft",
  "upload_pending",
  "review_required",
  "estimated",
]

function isDuplicateKeyError(error: unknown): boolean {
  const seen = new Set<unknown>()
  let current: unknown = error
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current)
    const candidate = current as {
      code?: string
      message?: string
      driverError?: unknown
      cause?: unknown
    }
    if (candidate.code === "23505") return true
    if (typeof candidate.message === "string" && /already exists/i.test(candidate.message)) {
      return true
    }
    current = candidate.driverError ?? candidate.cause
  }
  return false
}

type InjectedDependencies = {
  baseRepository: any
  quoteRepository: any
  quoteAssetRepository: any
  quoteAnalysisRepository: any
  quoteEventRepository: any
}

class QuotesModuleService extends MedusaService({
  Quote,
  QuoteAsset,
  QuoteAnalysis,
  QuoteEvent,
}) {
  protected baseRepository_: any
  protected quoteRepository_: any
  protected quoteAssetRepository_: any
  protected quoteAnalysisRepository_: any
  protected quoteEventRepository_: any

  constructor(dependencies: InjectedDependencies) {
    super(...arguments)
    this.baseRepository_ = dependencies.baseRepository
    this.quoteRepository_ = dependencies.quoteRepository
    this.quoteAssetRepository_ = dependencies.quoteAssetRepository
    this.quoteAnalysisRepository_ = dependencies.quoteAnalysisRepository
    this.quoteEventRepository_ = dependencies.quoteEventRepository
  }

  /* --------------------------------------------------------------------- *
   * Reads
   * --------------------------------------------------------------------- */

  @InjectManager()
  async retrieveQuoteOrThrow(
    id: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteRow> {
    const [row] = await this.quoteRepository_.find({ where: { id } }, context)
    if (!row) notFound("QUOTE_NOT_FOUND")
    return row
  }

  @InjectManager()
  async retrieveAssetOrThrow(
    id: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteAssetRow> {
    const [row] = await this.quoteAssetRepository_.find({ where: { id } }, context)
    if (!row) notFound("ASSET_NOT_FOUND")
    return row
  }

  @InjectManager()
  async retrieveAssetByPublicId(
    publicAssetId: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteAssetRow | null> {
    const [row] = await this.quoteAssetRepository_.find(
      { where: { public_asset_id: publicAssetId } },
      context,
    )
    return row ?? null
  }

  @InjectManager()
  async listAssets(
    quoteId: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteAssetRow[]> {
    return await this.quoteAssetRepository_.find(
      { where: { quote_id: quoteId }, orderBy: { created_at: "ASC", id: "ASC" } },
      context,
    )
  }

  /**
   * Every model row, paged, for the restore gate (§8.7.5 criterion 10).
   *
   * `verify-object-existence` compares the database with the two private buckets,
   * and quote models live in the same buckets as commission photographs under
   * their own `v1/quotes/` prefix. Without this read the gate could certify a
   * restore while every customer model was missing. Ordered by `id` so paging is
   * stable; the caller stops on a short page.
   */
  @InjectManager()
  async listAssetsForReconciliation(
    input: { take?: number; after_id?: string } = {},
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteAssetRow[]> {
    const take = Math.min(Math.max(input.take ?? 500, 1), 1000)
    return await this.quoteAssetRepository_.find(
      {
        ...(input.after_id ? { where: { id: { $gt: input.after_id } } } : {}),
        orderBy: { id: "ASC" },
        take,
      },
      context,
    )
  }

  @InjectManager()
  async listEventsFor(
    quoteId: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteEventRow[]> {
    return await this.quoteEventRepository_.find(
      { where: { quote_id: quoteId }, orderBy: { created_at: "ASC", id: "ASC" } },
      context,
    )
  }

  @InjectManager()
  async listAnalysesFor(
    quoteId: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteAnalysisRow[]> {
    return await this.quoteAnalysisRepository_.find(
      {
        where: { quote_id: quoteId },
        orderBy: { completed_at: "DESC", id: "DESC" },
      },
      context,
    )
  }

  /** The analysis a customer projection shows: the newest completed result. */
  @InjectManager()
  async retrieveLatestAnalysis(
    quoteId: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteAnalysisRow | null> {
    const [row] = await this.quoteAnalysisRepository_.find(
      {
        where: { quote_id: quoteId },
        orderBy: { completed_at: "DESC", id: "DESC" },
        take: 1,
      },
      context,
    )
    return row ?? null
  }

  @InjectManager()
  async listQuotesForOwner(
    ownerCustomerId: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteRow[]> {
    return await this.quoteRepository_.find(
      {
        where: { owner_customer_id: ownerCustomerId },
        orderBy: { created_at: "DESC" },
      },
      context,
    )
  }

  /**
   * The customer's own list, paged (§9.5 item 2148's quote surface).
   *
   * `listQuotesForOwner` answers every row because its callers are verifiers
   * that count fixtures. A page cannot do that: an account with years of quotes
   * would render the whole table, so the storefront asks for one page and the
   * filtered total. Owner-scoped here rather than filtered in the route, so a
   * caller cannot forget the `where`.
   */
  @InjectManager()
  async listOwnerQuotesPaged(
    ownerCustomerId: string,
    filter: { limit?: number; offset?: number } = {},
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ quotes: QuoteRow[]; count: number }> {
    const limit = Math.min(Math.max(filter.limit ?? 20, 1), 20)
    const offset = Math.max(filter.offset ?? 0, 0)
    const [quotes, count] = await this.quoteRepository_.findAndCount(
      {
        where: { owner_customer_id: ownerCustomerId },
        // Paging/order live in `options`: a top-level `take`/`skip` is ignored
        // by the repository and the whole table comes back.
        options: { limit, offset, orderBy: { created_at: "DESC" } },
      },
      context,
    )
    return { quotes, count }
  }

  /**
   * The staff work queue (§9.7 item 2577).
   *
   * Paged on the server: the board shows 20 rows and needs the total, so a
   * `take: 200` scan would render a pagination control that lies. Filters are
   * the three columns an operator triages on — status, assignee and the owning
   * customer — and the order is newest first, matching every other queue.
   */
  @InjectManager()
  async listQuotesForStaff(
    filter: {
      status?: QuoteStatus
      assigned_staff_user_id?: string
      owner_customer_id?: string
      limit?: number
      offset?: number
    } = {},
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ quotes: QuoteRow[]; count: number }> {
    const where: Record<string, unknown> = {}
    if (filter.status) where.status = filter.status
    if (filter.assigned_staff_user_id) {
      where.assigned_staff_user_id = filter.assigned_staff_user_id
    }
    if (filter.owner_customer_id) where.owner_customer_id = filter.owner_customer_id

    const limit = Math.min(Math.max(filter.limit ?? 20, 1), 100)
    const offset = Math.max(filter.offset ?? 0, 0)
    const [quotes, count] = await this.quoteRepository_.findAndCount(
      {
        where,
        // Medusa's repository takes paging/order in `options`, not at the top
        // level: a `take`/`skip` pair here is silently ignored and the whole
        // table comes back.
        options: { limit, offset, orderBy: { created_at: "DESC" } },
      },
      context,
    )
    return { quotes, count }
  }

  /* --------------------------------------------------------------------- *
   * Create (§9.7 item 2561)
   * --------------------------------------------------------------------- */

  @InjectManager()
  async createQuote(
    input: {
      owner_customer_id: string
      process_key: string
      material_key: string
      finish_key: string
      quantity: number
      infill_percent?: number | null
      layer_height_mm?: number | null
      customer_notes?: string | null
      currency_code: string
      idempotency_key?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteRow> {
    if (input.idempotency_key) {
      const existing = await this.findByOwnerIdempotencyKey_(input, context)
      if (existing) return existing
    }

    try {
      return await this.createQuote_(input, context)
    } catch (error) {
      // The unique violation aborts the transaction and Medusa rewrites it, so
      // the catch has to sit on the public method, outside that transaction
      // (the staff-access/bad-charge precedent). The winner is re-read and
      // returned, which is the whole meaning of the key.
      if (input.idempotency_key && isDuplicateKeyError(error)) {
        const winner = await this.findByOwnerIdempotencyKey_(input, context)
        if (winner) return winner
      }
      throw error
    }
  }

  @InjectTransactionManager()
  protected async createQuote_(
    input: {
      owner_customer_id: string
      process_key: string
      material_key: string
      finish_key: string
      quantity: number
      infill_percent?: number | null
      layer_height_mm?: number | null
      customer_notes?: string | null
      currency_code: string
      idempotency_key?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteRow> {
    const [created] = await this.quoteRepository_.create(
      [
        {
          owner_customer_id: input.owner_customer_id,
          status: "draft",
          process_key: input.process_key,
          material_key: input.material_key,
          finish_key: input.finish_key,
          quantity: input.quantity,
          infill_percent: input.infill_percent ?? null,
          layer_height_mm: input.layer_height_mm ?? null,
          customer_notes: input.customer_notes ?? null,
          aggregate_version: 1,
          spec_revision: 1,
          currency_code: input.currency_code,
          idempotency_key: input.idempotency_key ?? null,
        },
      ],
      context,
    )

    await this.appendEvent_(
      {
        quote_id: created.id,
        eventType: "quote_created",
        fromStatus: null,
        toStatus: "draft",
        actor: { kind: "customer", id: input.owner_customer_id, roles: [] },
        aggregateVersion: 1,
        specRevision: 1,
        message: null,
      },
      context,
    )

    return created
  }

  private async findByOwnerIdempotencyKey_(
    input: { owner_customer_id: string; idempotency_key?: string | null },
    context: Context<EntityManager>,
  ): Promise<QuoteRow | null> {
    if (!input.idempotency_key) return null
    const [row] = await this.quoteRepository_.find(
      {
        where: {
          owner_customer_id: input.owner_customer_id,
          idempotency_key: input.idempotency_key,
        },
      },
      context,
    )
    return row ?? null
  }

  /** Compensation for a draft whose customer link could not be written. */
  @InjectManager()
  async purgeQuoteDraft(
    quoteId: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<void> {
    await this.purgeQuoteDraft_(quoteId, context)
  }

  @InjectTransactionManager()
  protected async purgeQuoteDraft_(
    quoteId: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<void> {
    const quote = await this.retrieveQuoteOrThrow(quoteId, context)
    if (quote.status !== "draft") conflict("QUOTE_NOT_PURGEABLE")
    const assets = await this.listAssets(quoteId, context)
    if (assets.length > 0) conflict("QUOTE_NOT_PURGEABLE")
    // A belongsTo relation is a FK, so children go first inside one transaction.
    const manager = context.transactionManager as EntityManager
    await manager.nativeDelete("quote_event", { quote_id: quoteId })
    await this.quoteRepository_.delete([quoteId], context)
  }

  /* --------------------------------------------------------------------- *
   * State transitions
   * --------------------------------------------------------------------- */

  @InjectManager()
  async transitionQuote(
    input: {
      id: string
      expected_status: QuoteStatus
      expected_aggregate_version: number
      to_status: QuoteStatus
      actor: QuoteActor
      /** Customer-visible reason; required for a cancellation. */
      reason?: string | null
      /** Staff-only note on the same event; never shown to the customer. */
      private_note?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ quote: QuoteRow; event: QuoteEventRow }> {
    return await this.transitionQuote_(input, context)
  }

  @InjectTransactionManager()
  protected async transitionQuote_(
    input: {
      id: string
      expected_status: QuoteStatus
      expected_aggregate_version: number
      to_status: QuoteStatus
      actor: QuoteActor
      reason?: string | null
      private_note?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ quote: QuoteRow; event: QuoteEventRow }> {
    const current = await this.retrieveQuoteOrThrow(input.id, context)

    // Ownership first: a foreign customer gets the same 404 a missing quote
    // gets, before any status comparison can act as an oracle (§8.7.3 G2).
    if (input.actor.kind === "customer" && input.actor.id !== current.owner_customer_id) {
      notFound("QUOTE_NOT_FOUND")
    }
    if (current.status !== input.expected_status) conflict("STALE_STATUS")
    if (current.aggregate_version !== input.expected_aggregate_version) {
      conflict("STALE_STATE")
    }
    if (!isQuoteTransitionAllowed(input.expected_status, input.to_status)) {
      conflict("ILLEGAL_TRANSITION")
    }

    const edge = `${input.expected_status}>${input.to_status}`
    const guard = QUOTE_TRANSITION_GUARDS[edge]
    if (!guard) conflict("UNGUARDED_TRANSITION")
    if (!guard.actors.includes(input.actor.kind)) notAllowed("FORBIDDEN_ACTOR")
    if (
      input.actor.kind === "user" &&
      guard.roles &&
      !input.actor.roles.some((role) => guard.roles!.includes(role))
    ) {
      notAllowed("FORBIDDEN_ROLE")
    }
    if (input.to_status === "cancelled" && !input.reason?.trim()) {
      invalid("CANCELLATION_REASON_REQUIRED")
    }

    const event = await this.casAndAppend_(
      {
        quote: current,
        expectedStatus: input.expected_status,
        expectedVersion: input.expected_aggregate_version,
        toStatus: input.to_status,
        actor: input.actor,
        eventType: `status:${input.to_status}`,
        message: input.reason ?? null,
        privateNote: input.private_note ?? null,
      },
      context,
    )

    return { quote: await this.retrieveQuoteOrThrow(input.id, context), event }
  }

  /* --------------------------------------------------------------------- *
   * Staff operations (§9.7 item 2577)
   * --------------------------------------------------------------------- */

  /**
   * Assign (or clear) the staff owner of a quote.
   *
   * Assignment is not a state transition — the lifecycle is unchanged, so the
   * edge table is untouched — but it is a mutation an audit trail must record,
   * so the aggregate version advances and exactly one event lands with it, the
   * same CAS discipline every other write uses. The assignee is a *claim*: the
   * board passes an Admin user id, and a later role change narrows what that
   * person can actually do, because `requireRole` reads live grants per request.
   */
  @InjectManager()
  async assignQuote(
    input: {
      quote_id: string
      assigned_staff_user_id: string | null
      expected_aggregate_version: number
      actor: QuoteActor
      private_note?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ quote: QuoteRow; event: QuoteEventRow | null }> {
    return await this.assignQuote_(input, context)
  }

  @InjectTransactionManager()
  protected async assignQuote_(
    input: {
      quote_id: string
      assigned_staff_user_id: string | null
      expected_aggregate_version: number
      actor: QuoteActor
      private_note?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ quote: QuoteRow; event: QuoteEventRow | null }> {
    if (input.actor.kind !== "user") notAllowed("FORBIDDEN_ACTOR")
    if (!input.actor.roles.includes("ops") && !input.actor.roles.includes("admin")) {
      notAllowed("FORBIDDEN_ROLE")
    }

    const current = await this.retrieveQuoteOrThrow(input.quote_id, context)
    if (TERMINAL_QUOTE_STATUSES.includes(current.status)) conflict("TERMINAL_QUOTE")
    if (current.aggregate_version !== input.expected_aggregate_version) {
      conflict("STALE_STATE")
    }

    let target: string | null = null
    if (input.assigned_staff_user_id !== null) {
      const candidate = String(input.assigned_staff_user_id).trim()
      if (candidate.length === 0 || candidate.length > 128) invalid("INVALID_ASSIGNEE")
      target = candidate
    }

    // Re-sending the same assignment is not a state change, so it neither
    // advances the version nor appends a second identical row.
    if (current.assigned_staff_user_id === target) {
      return { quote: current, event: null }
    }

    const nextVersion = current.aggregate_version + 1
    const manager = context.transactionManager as EntityManager
    const affected: number = await manager.nativeUpdate(
      "quote",
      { id: current.id, aggregate_version: input.expected_aggregate_version },
      {
        assigned_staff_user_id: target,
        aggregate_version: nextVersion,
        updated_at: new Date(),
      },
    )
    if (affected !== 1) conflict("STALE_STATE")

    const event = await this.appendEvent_(
      {
        quote_id: current.id,
        eventType: target === null ? "assignment:cleared" : "assignment:assigned",
        fromStatus: current.status,
        toStatus: current.status,
        actor: input.actor,
        aggregateVersion: nextVersion,
        specRevision: current.spec_revision,
        privateNote: input.private_note ?? null,
      },
      context,
    )

    return { quote: await this.retrieveQuoteOrThrow(current.id, context), event }
  }

  /**
   * Ask the customer for a replacement model (§9.7 items 2574/2577).
   *
   * The edge back to `upload_pending` belongs to the *customer* — they are the
   * one who uploads — so staff cannot take it. What staff can do is record the
   * request: one version-bumping event whose `public_message` is the customer
   * instruction and whose `private_note` stays internal. The quote's status is
   * deliberately unchanged; implying an upload is pending when no file has been
   * supplied would be a state the pipeline cannot honour.
   */
  @InjectManager()
  async requestQuoteReplacement(
    input: {
      quote_id: string
      expected_aggregate_version: number
      actor: QuoteActor
      message?: string | null
      private_note?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ quote: QuoteRow; event: QuoteEventRow }> {
    return await this.requestQuoteReplacement_(input, context)
  }

  @InjectTransactionManager()
  protected async requestQuoteReplacement_(
    input: {
      quote_id: string
      expected_aggregate_version: number
      actor: QuoteActor
      message?: string | null
      private_note?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ quote: QuoteRow; event: QuoteEventRow }> {
    if (input.actor.kind !== "user") notAllowed("FORBIDDEN_ACTOR")
    if (!input.actor.roles.includes("ops") && !input.actor.roles.includes("admin")) {
      notAllowed("FORBIDDEN_ROLE")
    }

    const current = await this.retrieveQuoteOrThrow(input.quote_id, context)
    if (current.status !== "review_required" && current.status !== "estimated") {
      conflict("QUOTE_NOT_REPLACEABLE")
    }
    if (current.aggregate_version !== input.expected_aggregate_version) {
      conflict("STALE_STATE")
    }

    const nextVersion = current.aggregate_version + 1
    const manager = context.transactionManager as EntityManager
    const affected: number = await manager.nativeUpdate(
      "quote",
      { id: current.id, aggregate_version: input.expected_aggregate_version },
      { aggregate_version: nextVersion, updated_at: new Date() },
    )
    if (affected !== 1) conflict("STALE_STATE")

    const event = await this.appendEvent_(
      {
        quote_id: current.id,
        eventType: "staff:replacement_requested",
        fromStatus: current.status,
        toStatus: current.status,
        actor: input.actor,
        aggregateVersion: nextVersion,
        specRevision: current.spec_revision,
        message: input.message ?? null,
        privateNote: input.private_note ?? null,
      },
      context,
    )

    return { quote: await this.retrieveQuoteOrThrow(current.id, context), event }
  }

  /**
   * CAS `status + aggregate_version`, then append exactly one event.
   * Shared by every internal transition so the two counters can never advance
   * separately from the trail that records why.
   */
  private async casAndAppend_(
    input: {
      quote: QuoteRow
      expectedStatus: QuoteStatus
      expectedVersion: number
      toStatus: QuoteStatus
      actor: QuoteActor
      eventType: string
      message?: string | null
      privateNote?: string | null
      specRevision?: number
    },
    context: Context<EntityManager>,
  ): Promise<QuoteEventRow> {
    const manager = context.transactionManager as EntityManager
    const nextVersion = input.expectedVersion + 1
    // @transition: status CAS
    const affected: number = await manager.nativeUpdate(
      "quote",
      {
        id: input.quote.id,
        status: input.expectedStatus,
        aggregate_version: input.expectedVersion,
      },
      {
        status: input.toStatus,
        aggregate_version: nextVersion,
        updated_at: new Date(),
      },
    )
    if (affected !== 1) conflict("STALE_STATE")

    return await this.appendEvent_(
      {
        quote_id: input.quote.id,
        eventType: input.eventType,
        fromStatus: input.expectedStatus,
        toStatus: input.toStatus,
        actor: input.actor,
        aggregateVersion: nextVersion,
        specRevision: input.specRevision ?? input.quote.spec_revision,
        message: input.message ?? null,
        privateNote: input.privateNote ?? null,
      },
      context,
    )
  }

  /* --------------------------------------------------------------------- *
   * Upload lifecycle (§9.7 items 2563/2564/2566)
   * --------------------------------------------------------------------- */

  @InjectManager()
  async createUploadIntent(
    input: {
      quote_id: string
      actor: QuoteActor
      extension: QuoteMeshExtension
      declared_content_type: string
      original_filename: string
      claimed_byte_size: number
      client_sha256_claim?: string | null
      public_asset_id: string
      staging_key: string
      quarantine_key: string
      intent_expires_at: Date
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ asset: QuoteAssetRow; quote: QuoteRow }> {
    return await this.createUploadIntent_(input, context)
  }

  @InjectTransactionManager()
  protected async createUploadIntent_(
    input: {
      quote_id: string
      actor: QuoteActor
      extension: QuoteMeshExtension
      declared_content_type: string
      original_filename: string
      claimed_byte_size: number
      client_sha256_claim?: string | null
      public_asset_id: string
      staging_key: string
      quarantine_key: string
      intent_expires_at: Date
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ asset: QuoteAssetRow; quote: QuoteRow }> {
    const quote = await this.retrieveQuoteOrThrow(input.quote_id, context)
    if (input.actor.kind === "customer" && input.actor.id !== quote.owner_customer_id) {
      notFound("QUOTE_NOT_FOUND")
    }
    if (!REPLACEABLE_STATUSES.includes(quote.status)) {
      conflict("UPLOAD_NOT_ALLOWED_IN_STATUS")
    }
    // The workflow derives this type from the extension; the module refuses a
    // disagreement too, so a direct service call cannot smuggle a browser's
    // `Content-Type` past the canonical table.
    if (input.declared_content_type !== canonicalModelContentType(input.extension)) {
      invalid("CONTENT_TYPE_MISMATCH")
    }
    if (
      !Number.isInteger(input.claimed_byte_size) ||
      input.claimed_byte_size <= 0 ||
      input.claimed_byte_size > QUOTE_INTAKE_MAX_BYTES
    ) {
      invalid("INVALID_BYTE_SIZE")
    }

    const manager = context.transactionManager as EntityManager
    const previous = await this.listAssets(quote.id, context)
    const liveIntents = previous.filter(
      (asset) => asset.state === "intent" || asset.state === "uploaded",
    )

    // An unfinalized retry replaces the prior intent in the same transaction;
    // finalized or processing bytes are never abandoned.
    for (const asset of liveIntents) {
      const affected: number = await manager.nativeUpdate(
        "quote_asset",
        { id: asset.id, state: asset.state },
        { state: "abandoned", updated_at: new Date() },
      )
      if (affected !== 1) conflict("STALE_ASSET")
    }

    const finalizedModel = previous.some(
      (asset) =>
        asset.finalized_at !== null &&
        !["abandoned", "expired", "deleted", "rejected"].includes(asset.state),
    )
    const specRevision = finalizedModel ? quote.spec_revision + 1 : quote.spec_revision

    if (finalizedModel) {
      // A replaced model has no price: the snapshot described the old bytes, so
      // it is cleared in the same write that names the new revision.
      const affected: number = await manager.nativeUpdate(
        "quote",
        { id: quote.id, spec_revision: quote.spec_revision },
        {
          spec_revision: specRevision,
          total_minor: null,
          pricing_version: null,
          pricing_snapshot: null,
          snapshot_sha256: null,
          expires_at: null,
          updated_at: new Date(),
        },
      )
      if (affected !== 1) conflict("STALE_STATE")

      await this.appendEvent_(
        {
          quote_id: quote.id,
          eventType: "spec_revision_replaced",
          fromStatus: quote.status,
          toStatus: quote.status,
          actor: input.actor,
          aggregateVersion: quote.aggregate_version,
          specRevision,
          message: null,
        },
        context,
      )
    }

    const [asset] = await this.quoteAssetRepository_.create(
      [
        {
          quote_id: quote.id,
          public_asset_id: input.public_asset_id,
          role: "model",
          spec_revision: specRevision,
          original_filename: input.original_filename,
          extension: input.extension,
          declared_content_type: input.declared_content_type,
          staging_key: input.staging_key,
          quarantine_key: input.quarantine_key,
          claimed_byte_size: input.claimed_byte_size,
          client_sha256_claim: input.client_sha256_claim ?? null,
          state: "intent",
          intent_expires_at: input.intent_expires_at,
          sign_count: 1,
          finalize_attempt_count: 0,
          parse_attempt_count: 0,
          virus_scan_state: "pending",
        },
      ],
      context,
    )

    let currentQuote = await this.retrieveQuoteOrThrow(quote.id, context)
    if (currentQuote.status === "draft" || currentQuote.status === "review_required" || currentQuote.status === "estimated") {
      await this.casAndAppend_(
        {
          quote: currentQuote,
          expectedStatus: currentQuote.status,
          expectedVersion: currentQuote.aggregate_version,
          toStatus: "upload_pending",
          actor: input.actor,
          eventType: "status:upload_pending",
          message: null,
          specRevision,
        },
        context,
      )
      currentQuote = await this.retrieveQuoteOrThrow(quote.id, context)
    } else {
      await this.appendEvent_(
        {
          quote_id: quote.id,
          eventType: "upload_intent_created",
          fromStatus: currentQuote.status,
          toStatus: currentQuote.status,
          actor: input.actor,
          aggregateVersion: currentQuote.aggregate_version,
          specRevision,
          message: null,
        },
        context,
      )
    }

    return { asset, quote: currentQuote }
  }

  @InjectManager()
  async claimAssetFinalize(
    input: { asset_id: string; quote_id: string; claimed_byte_size: number },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteAssetRow> {
    return await this.claimAssetFinalize_(input, context)
  }

  @InjectTransactionManager()
  protected async claimAssetFinalize_(
    input: { asset_id: string; quote_id: string; claimed_byte_size: number },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteAssetRow> {
    const asset = await this.retrieveAssetOrThrow(input.asset_id, context)
    if (asset.quote_id !== input.quote_id) conflict("ASSET_NOT_OWNED")
    if (asset.state !== "intent") conflict("STALE_INTENT")
    if (asset.intent_expires_at && asset.intent_expires_at.getTime() < Date.now()) {
      conflict("INTENT_EXPIRED")
    }
    if (asset.claimed_byte_size !== input.claimed_byte_size) {
      conflict("BYTE_SIZE_MISMATCH")
    }
    if (input.claimed_byte_size > QUOTE_INTAKE_MAX_BYTES) {
      invalid("INVALID_BYTE_SIZE")
    }

    const manager = context.transactionManager as EntityManager
    const affected: number = await manager.nativeUpdate(
      "quote_asset",
      { id: asset.id, state: "intent" },
      {
        state: "uploaded",
        finalized_at: new Date(),
        finalize_attempt_count: asset.finalize_attempt_count + 1,
        updated_at: new Date(),
      },
    )
    if (affected !== 1) conflict("STALE_INTENT")
    return await this.retrieveAssetOrThrow(asset.id, context)
  }

  /** `uploaded → quarantined`: the copy exists and the quote moves with it. */
  @InjectManager()
  async markAssetQuarantined(
    input: {
      asset_id: string
      quote_id: string
      byte_size: number
      sha256: string
      client_sha256_claim?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ asset: QuoteAssetRow; quote: QuoteRow }> {
    return await this.markAssetQuarantined_(input, context)
  }

  @InjectTransactionManager()
  protected async markAssetQuarantined_(
    input: {
      asset_id: string
      quote_id: string
      byte_size: number
      sha256: string
      client_sha256_claim?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ asset: QuoteAssetRow; quote: QuoteRow }> {
    const asset = await this.retrieveAssetOrThrow(input.asset_id, context)
    if (asset.quote_id !== input.quote_id) conflict("ASSET_NOT_OWNED")

    const manager = context.transactionManager as EntityManager
    const affected: number = await manager.nativeUpdate(
      "quote_asset",
      { id: asset.id, state: "uploaded" },
      {
        state: "quarantined",
        byte_size: input.byte_size,
        sha256: input.sha256,
        client_sha256_claim: input.client_sha256_claim ?? null,
        updated_at: new Date(),
      },
    )
    if (affected !== 1) conflict("STALE_ASSET")

    let quote = await this.retrieveQuoteOrThrow(input.quote_id, context)
    if (quote.status === "upload_pending") {
      await this.casAndAppend_(
        {
          quote,
          expectedStatus: "upload_pending",
          expectedVersion: quote.aggregate_version,
          toStatus: "quarantined",
          actor: { kind: "system", id: "finalize-upload", roles: [] },
          eventType: "status:quarantined",
          specRevision: asset.spec_revision,
          message: null,
        },
        context,
      )
      quote = await this.retrieveQuoteOrThrow(input.quote_id, context)
    }

    return { asset: await this.retrieveAssetOrThrow(asset.id, context), quote }
  }

  /**
   * Allocate one parser attempt (§9.7 item 2566).
   *
   * The counter is incremented here and nowhere else. Once the third attempt has
   * run, a further enqueue is refused and the asset and quote go terminal with
   * `retry_exhausted` — an upload cannot be retried into existence forever.
   */
  @InjectManager()
  async allocateAnalysisAttempt(
    input: {
      asset_id: string
      quote_id: string
      job_id: string
      spec_revision: number
      sha256: string
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ asset: QuoteAssetRow; quote: QuoteRow; enqueued: boolean }> {
    return await this.allocateAnalysisAttempt_(input, context)
  }

  @InjectTransactionManager()
  protected async allocateAnalysisAttempt_(
    input: {
      asset_id: string
      quote_id: string
      job_id: string
      spec_revision: number
      sha256: string
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ asset: QuoteAssetRow; quote: QuoteRow; enqueued: boolean }> {
    const asset = await this.retrieveAssetOrThrow(input.asset_id, context)
    if (asset.quote_id !== input.quote_id) conflict("ASSET_NOT_OWNED")
    if (asset.sha256 !== input.sha256) conflict("CHECKSUM_MISMATCH")
    if (asset.spec_revision !== input.spec_revision) conflict("STALE_SPEC_REVISION")

    const quote = await this.retrieveQuoteOrThrow(input.quote_id, context)
    if (quote.spec_revision !== asset.spec_revision) conflict("STALE_SPEC_REVISION")

    // A re-publish of the same job after an uncertain acknowledgement is not a
    // new attempt: the job id is already on the row.
    if (asset.analysis_job_id === input.job_id && asset.state === "processing") {
      return { asset, quote, enqueued: true }
    }

    const retry = asset.state === "retryable_error"
    if (asset.state !== "quarantined" && !retry) conflict("ASSET_NOT_QUEUEABLE")
    if (!asset.sha256) conflict("ASSET_HASH_MISSING")

    if (asset.parse_attempt_count >= QUOTE_MAX_PARSE_ATTEMPTS) {
      await this.rejectForRetryExhausted_(
        asset,
        quote,
        context,
        "retry_exhausted",
      )
      return {
        asset: await this.retrieveAssetOrThrow(asset.id, context),
        quote: await this.retrieveQuoteOrThrow(input.quote_id, context),
        enqueued: false,
      }
    }

    const manager = context.transactionManager as EntityManager
    const affected: number = await manager.nativeUpdate(
      "quote_asset",
      { id: asset.id, state: asset.state },
      {
        state: "processing",
        analysis_job_id: input.job_id,
        parse_attempt_count: asset.parse_attempt_count + 1,
        updated_at: new Date(),
      },
    )
    if (affected !== 1) conflict("STALE_ASSET")

    let current = quote
    if (quote.status === "quarantined") {
      await this.casAndAppend_(
        {
          quote,
          expectedStatus: "quarantined",
          expectedVersion: quote.aggregate_version,
          toStatus: "processing",
          actor: { kind: "system", id: "enqueue-analysis", roles: [] },
          eventType: "status:processing",
          specRevision: asset.spec_revision,
          message: null,
        },
        context,
      )
      current = await this.retrieveQuoteOrThrow(input.quote_id, context)
    } else {
      await this.appendEvent_(
        {
          quote_id: quote.id,
          eventType: "analysis_retry_enqueued",
          fromStatus: quote.status,
          toStatus: quote.status,
          actor: { kind: "system", id: "enqueue-analysis", roles: [] },
          aggregateVersion: quote.aggregate_version,
          specRevision: asset.spec_revision,
          message: null,
        },
        context,
      )
    }

    return {
      asset: await this.retrieveAssetOrThrow(asset.id, context),
      quote: current,
      enqueued: true,
    }
  }

  private async rejectForRetryExhausted_(
    asset: QuoteAssetRow,
    quote: QuoteRow,
    context: Context<EntityManager>,
    message: string,
  ): Promise<void> {
    const manager = context.transactionManager as EntityManager
    const affected: number = await manager.nativeUpdate(
      "quote_asset",
      { id: asset.id, state: asset.state },
      { state: "rejected", updated_at: new Date() },
    )
    if (affected !== 1) conflict("STALE_ASSET")

    if (!TERMINAL_QUOTE_STATUSES.includes(quote.status)) {
      await this.casAndAppend_(
        {
          quote,
          expectedStatus: quote.status,
          expectedVersion: quote.aggregate_version,
          toStatus: "rejected",
          actor: { kind: "system", id: "enqueue-analysis", roles: [] },
          eventType: "analysis_retry_exhausted",
          specRevision: asset.spec_revision,
          message,
        },
        context,
      )
    }
  }

  /**
   * A parser attempt failed. `processing → retryable_error` leaves the row for a
   * fresh enqueue; the third failure is terminal.
   */
  @InjectManager()
  async recordAnalysisFailure(
    input: {
      asset_id: string
      quote_id: string
      job_id: string
      spec_revision: number
      failure_code: string
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ asset: QuoteAssetRow; quote: QuoteRow; terminal: boolean }> {
    return await this.recordAnalysisFailure_(input, context)
  }

  @InjectTransactionManager()
  protected async recordAnalysisFailure_(
    input: {
      asset_id: string
      quote_id: string
      job_id: string
      spec_revision: number
      failure_code: string
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ asset: QuoteAssetRow; quote: QuoteRow; terminal: boolean }> {
    const asset = await this.retrieveAssetOrThrow(input.asset_id, context)
    if (asset.quote_id !== input.quote_id) conflict("ASSET_NOT_OWNED")
    if (asset.analysis_job_id !== input.job_id) conflict("STALE_JOB")
    if (asset.spec_revision !== input.spec_revision) conflict("STALE_SPEC_REVISION")
    if (asset.state !== "processing") conflict("ASSET_NOT_PROCESSING")

    const quote = await this.retrieveQuoteOrThrow(input.quote_id, context)
    const terminal = asset.parse_attempt_count >= QUOTE_MAX_PARSE_ATTEMPTS

    const manager = context.transactionManager as EntityManager
    if (terminal) {
      // The rejection row carries the failure code as its message; no second
      // event is appended for the same fact.
      await this.rejectForRetryExhausted_(
        asset,
        quote,
        context,
        input.failure_code,
      )
    } else {
      const affected: number = await manager.nativeUpdate(
        "quote_asset",
        { id: asset.id, state: "processing" },
        { state: "retryable_error", updated_at: new Date() },
      )
      if (affected !== 1) conflict("STALE_ASSET")

      await this.appendEvent_(
        {
          quote_id: quote.id,
          eventType: "analysis_failed",
          fromStatus: quote.status,
          toStatus: quote.status,
          actor: { kind: "system", id: "analysis-supervisor", roles: [] },
          aggregateVersion: quote.aggregate_version,
          specRevision: asset.spec_revision,
          message: input.failure_code,
        },
        context,
      )
    }

    return {
      asset: await this.retrieveAssetOrThrow(asset.id, context),
      quote: await this.retrieveQuoteOrThrow(quote.id, context),
      terminal,
    }
  }

  /**
   * Persist one validated parser result and move the aggregate.
   *
   * A replay of the same job answers the stored row; the same job with different
   * evidence is a contradiction and is refused. The unique
   * `(asset, parser_version, input_sha256)` index is the backstop.
   */
  @InjectManager()
  async persistAnalysisResult(
    input: {
      result: {
        job_id: string
        asset_id: string
        spec_revision: number
        input_sha256: string
        parser_version: string
        schema_version: number
        result: "valid" | "review_required" | "rejected"
        rejection_reason?: string | null
        unit?: string | null
        bounds_mm?: { x: number; y: number; z: number } | null
        volume_mm3?: number | null
        vertex_count?: number | null
        triangle_count?: number | null
        component_count?: number | null
        watertight?: boolean | null
        manifold?: boolean | null
        review_reasons?: string[] | null
      }
      /** Omitted when a clean parse leaves the status to the estimate step. */
      to_status?: "estimated" | "review_required" | "rejected"
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ analysis: QuoteAnalysisRow; quote: QuoteRow; replayed: boolean }> {
    return await this.persistAnalysisResult_(input, context)
  }

  @InjectTransactionManager()
  protected async persistAnalysisResult_(
    input: {
      result: {
        job_id: string
        asset_id: string
        spec_revision: number
        input_sha256: string
        parser_version: string
        schema_version: number
        result: "valid" | "review_required" | "rejected"
        rejection_reason?: string | null
        unit?: string | null
        bounds_mm?: { x: number; y: number; z: number } | null
        volume_mm3?: number | null
        vertex_count?: number | null
        triangle_count?: number | null
        component_count?: number | null
        watertight?: boolean | null
        manifold?: boolean | null
        review_reasons?: string[] | null
      }
      /** Omitted when a clean parse leaves the status to the estimate step. */
      to_status?: "estimated" | "review_required" | "rejected"
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ analysis: QuoteAnalysisRow; quote: QuoteRow; replayed: boolean }> {
    const { result } = input
    const asset = await this.retrieveAssetOrThrow(result.asset_id, context)

    const [existing] = await this.quoteAnalysisRepository_.find(
      { where: { job_id: result.job_id } },
      context,
    )
    if (existing) {
      const sameEvidence =
        existing.input_sha256 === result.input_sha256 &&
        existing.spec_revision === result.spec_revision &&
        existing.parser_version === result.parser_version
      if (!sameEvidence) conflict("ANALYSIS_RESULT_CONFLICT")
      return {
        analysis: existing,
        quote: await this.retrieveQuoteOrThrow(asset.quote_id, context),
        replayed: true,
      }
    }

    const quote = await this.retrieveQuoteOrThrow(asset.quote_id, context)
    if (asset.state !== "processing") conflict("ASSET_NOT_PROCESSING")
    // The status is the caller's routing decision, but a price is not: an
    // `estimated` quote must already carry a stored total (item 2573), and a
    // result alone can never create one.
    if (input.to_status === "estimated" && !quote.total_minor) conflict("PRICE_MISSING")
    if (asset.analysis_job_id !== result.job_id) conflict("STALE_JOB")
    if (asset.spec_revision !== result.spec_revision) conflict("STALE_SPEC_REVISION")
    if (quote.spec_revision !== result.spec_revision) conflict("STALE_SPEC_REVISION")
    if (asset.sha256 !== result.input_sha256) conflict("CHECKSUM_MISMATCH")

    const [analysis] = await this.quoteAnalysisRepository_.create(
      [
        {
          quote_id: quote.id,
          asset_id: asset.id,
          job_id: result.job_id,
          input_sha256: result.input_sha256,
          spec_revision: result.spec_revision,
          schema_version: result.schema_version,
          parser_version: result.parser_version,
          analysis_state: result.result,
          unit: result.unit ?? null,
          bounds_x_mm: result.bounds_mm?.x ?? null,
          bounds_y_mm: result.bounds_mm?.y ?? null,
          bounds_z_mm: result.bounds_mm?.z ?? null,
          volume_mm3: result.volume_mm3 ?? null,
          vertex_count: result.vertex_count ?? null,
          triangle_count: result.triangle_count ?? null,
          component_count: result.component_count ?? null,
          watertight: result.watertight ?? null,
          manifold: result.manifold ?? null,
          // Canonical order and no duplicates: the array is a set of codes, and
          // two clients must render the same list for the same file.
          review_reasons: normalizeReviewReasons(result.review_reasons),
          rejection_reason: result.rejection_reason ?? null,
          completed_at: new Date(),
        },
      ],
      context,
    )

    const manager = context.transactionManager as EntityManager
    const affected: number = await manager.nativeUpdate(
      "quote_asset",
      { id: asset.id, state: "processing" },
      { state: "accepted", updated_at: new Date() },
    )
    if (affected !== 1) conflict("STALE_ASSET")

    if (input.to_status && !TERMINAL_QUOTE_STATUSES.includes(quote.status)) {
      await this.casAndAppend_(
        {
          quote,
          expectedStatus: quote.status,
          expectedVersion: quote.aggregate_version,
          toStatus: input.to_status,
          actor: { kind: "worker", id: "private-media-worker", roles: [] },
          eventType: `analysis:${result.result}`,
          specRevision: result.spec_revision,
          message: result.result === "rejected" ? result.rejection_reason ?? null : null,
        },
        context,
      )
    }

    return {
      analysis,
      quote: await this.retrieveQuoteOrThrow(quote.id, context),
      replayed: false,
    }
  }

  /**
   * `processing → rejected` for a file the parser refused outright, without
   * inventing geometry or a price. Used by accept-analysis-result when the
   * worker's own verdict is `rejected` and no quotes transitions were made.
   */
  @InjectManager()
  async rejectAsset(
    input: {
      asset_id: string
      quote_id: string
      reason: string
      actor: QuoteActor
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ asset: QuoteAssetRow; quote: QuoteRow }> {
    return await this.rejectAsset_(input, context)
  }

  @InjectTransactionManager()
  protected async rejectAsset_(
    input: { asset_id: string; quote_id: string; reason: string; actor: QuoteActor },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ asset: QuoteAssetRow; quote: QuoteRow }> {
    const asset = await this.retrieveAssetOrThrow(input.asset_id, context)
    if (asset.quote_id !== input.quote_id) conflict("ASSET_NOT_OWNED")

    const manager = context.transactionManager as EntityManager
    const affected: number = await manager.nativeUpdate(
      "quote_asset",
      { id: asset.id, state: asset.state },
      { state: "rejected", updated_at: new Date() },
    )
    if (affected !== 1) conflict("STALE_ASSET")

    const quote = await this.retrieveQuoteOrThrow(input.quote_id, context)
    if (!TERMINAL_QUOTE_STATUSES.includes(quote.status)) {
      await this.casAndAppend_(
        {
          quote,
          expectedStatus: quote.status,
          expectedVersion: quote.aggregate_version,
          toStatus: "rejected",
          actor: input.actor,
          eventType: "analysis:rejected",
          specRevision: asset.spec_revision,
          message: input.reason,
        },
        context,
      )
    }

    return {
      asset: await this.retrieveAssetOrThrow(asset.id, context),
      quote: await this.retrieveQuoteOrThrow(input.quote_id, context),
    }
  }

  /* --------------------------------------------------------------------- *
   * Pricing, acceptance, conversion (§9.7 items 2575/2592)
   * --------------------------------------------------------------------- */

  @InjectManager()
  async applyQuotePrice(
    input: {
      quote_id: string
      actor: QuoteActor
      snapshot: QuotePriceSnapshot
      expires_at: Date
      expected_aggregate_version: number
      /** Customer-visible note on the price event. */
      message?: string | null
      /** Staff-only note on the same event. */
      private_note?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ quote: QuoteRow; snapshot_sha256: string }> {
    return await this.applyQuotePrice_(input, context)
  }

  @InjectTransactionManager()
  protected async applyQuotePrice_(
    input: {
      quote_id: string
      actor: QuoteActor
      snapshot: QuotePriceSnapshot
      expires_at: Date
      expected_aggregate_version: number
      message?: string | null
      private_note?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ quote: QuoteRow; snapshot_sha256: string }> {
    if (input.actor.kind !== "user") notAllowed("FORBIDDEN_ACTOR")
    if (!input.actor.roles.includes("finance") && !input.actor.roles.includes("admin")) {
      notAllowed("FORBIDDEN_ROLE")
    }

    const parsed = QuotePriceSnapshotSchema.safeParse(input.snapshot)
    if (!parsed.success) invalid("INVALID_PRICE_SNAPSHOT")
    const snapshot = parsed.data
    // A staff price is arithmetic, not free text: the snapshot must reproduce
    // its own total from its own inputs, or the customer would accept a sum
    // nobody can recompute at conversion (§8.7.3 G9).
    if (!verifyQuoteSnapshot(snapshot)) invalid("INVALID_PRICE_SNAPSHOT")

    const quote = await this.retrieveQuoteOrThrow(input.quote_id, context)
    if (quote.status !== "review_required" && quote.status !== "estimated") {
      conflict("QUOTE_NOT_PRICEABLE")
    }
    // The caller's observed version is the CAS token; a second staff member
    // revising the same quote must not overwrite the first decision.
    if (quote.aggregate_version !== input.expected_aggregate_version) {
      conflict("STALE_STATE")
    }
    if (snapshot.currency_code !== quote.currency_code) conflict("CURRENCY_MISMATCH")
    if (snapshot.quantity !== quote.quantity) conflict("QUANTITY_MISMATCH")
    if (!(input.expires_at instanceof Date) || input.expires_at.getTime() <= Date.now()) {
      invalid("INVALID_EXPIRY")
    }

    const digest = quoteSnapshotSha256(snapshot)
    const nextRevision = quote.spec_revision + 1
    const nextVersion = quote.aggregate_version + 1

    const manager = context.transactionManager as EntityManager
    // @transition: status CAS
    const affected: number = await manager.nativeUpdate(
      "quote",
      {
        id: quote.id,
        status: quote.status,
        aggregate_version: quote.aggregate_version,
      },
      {
        status: "sent",
        aggregate_version: nextVersion,
        spec_revision: nextRevision,
        total_minor: snapshot.total_minor,
        pricing_version: snapshot.pricing_version,
        pricing_snapshot: snapshot,
        snapshot_sha256: digest,
        expires_at: input.expires_at,
        updated_at: new Date(),
      },
    )
    if (affected !== 1) conflict("STALE_STATE")

    await this.appendEvent_(
      {
        quote_id: quote.id,
        eventType: "quote_priced",
        fromStatus: quote.status,
        toStatus: "sent",
        actor: input.actor,
        aggregateVersion: nextVersion,
        specRevision: nextRevision,
        message: input.message ?? null,
        privateNote: input.private_note ?? null,
      },
      context,
    )

    return {
      quote: await this.retrieveQuoteOrThrow(quote.id, context),
      snapshot_sha256: digest,
    }
  }

  /**
   * The engine's own price (§9.7 item 2577).
   *
   * Separate from `applyQuotePrice` on purpose: that one is a *staff decision*
   * (finance/admin, `review_required|estimated → sent`) and this one is a
   * *system computation* (`processing → estimated`). Folding the engine into the
   * staff method would mean a service actor could move a quote to `sent`, which
   * is the one edge that publishes a price to a customer.
   *
   * The actor is fixed here, never supplied by the caller, so no route can
   * invoke this through a body it controls. The edge it uses is the one the
   * guard table already grants a system actor, and the CAS keeps a replayed
   * analysis result from pricing twice.
   */
  @InjectManager()
  async recordEstimate(
    input: {
      quote_id: string
      snapshot: QuotePriceSnapshot
      expected_aggregate_version: number
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ quote: QuoteRow; snapshot_sha256: string }> {
    return await this.recordEstimate_(input, context)
  }

  @InjectTransactionManager()
  protected async recordEstimate_(
    input: {
      quote_id: string
      snapshot: QuotePriceSnapshot
      expected_aggregate_version: number
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ quote: QuoteRow; snapshot_sha256: string }> {
    const parsed = QuotePriceSnapshotSchema.safeParse(input.snapshot)
    if (!parsed.success) invalid("INVALID_PRICE_SNAPSHOT")
    const snapshot = parsed.data
    if (!verifyQuoteSnapshot(snapshot)) invalid("INVALID_PRICE_SNAPSHOT")

    const quote = await this.retrieveQuoteOrThrow(input.quote_id, context)
    // Only the pipeline prices from `processing`: a review-required quote is a
    // person's job, and `estimated` already holds a price this method must not
    // silently replace.
    if (quote.status !== "processing") conflict("QUOTE_NOT_ESTIMABLE")
    if (quote.aggregate_version !== input.expected_aggregate_version) {
      conflict("STALE_STATE")
    }
    if (snapshot.currency_code !== quote.currency_code) conflict("CURRENCY_MISMATCH")
    if (snapshot.quantity !== quote.quantity) conflict("QUANTITY_MISMATCH")

    const digest = quoteSnapshotSha256(snapshot)
    const nextVersion = quote.aggregate_version + 1

    const manager = context.transactionManager as EntityManager
    // @transition: status CAS
    const affected: number = await manager.nativeUpdate(
      "quote",
      {
        id: quote.id,
        status: quote.status,
        aggregate_version: quote.aggregate_version,
      },
      {
        status: "estimated",
        aggregate_version: nextVersion,
        total_minor: snapshot.total_minor,
        pricing_version: snapshot.pricing_version,
        pricing_snapshot: snapshot,
        snapshot_sha256: digest,
        updated_at: new Date(),
      },
    )
    if (affected !== 1) conflict("STALE_STATE")

    await this.appendEvent_(
      {
        quote_id: quote.id,
        eventType: "quote_estimated",
        fromStatus: quote.status,
        toStatus: "estimated",
        actor: { kind: "system", id: "calculate-estimate", roles: [] },
        aggregateVersion: nextVersion,
        // An estimate prices the spec it measured; it does not revise it.
        specRevision: quote.spec_revision,
        message: null,
        privateNote: null,
      },
      context,
    )

    return {
      quote: await this.retrieveQuoteOrThrow(quote.id, context),
      snapshot_sha256: digest,
    }
  }

  @InjectManager()
  async acceptQuote(
    input: {
      quote_id: string
      actor: QuoteActor
      expected_aggregate_version: number
      accepted_spec_revision: number
      snapshot_sha256: string
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ quote: QuoteRow; event: QuoteEventRow }> {
    return await this.acceptQuote_(input, context)
  }

  @InjectTransactionManager()
  protected async acceptQuote_(
    input: {
      quote_id: string
      actor: QuoteActor
      expected_aggregate_version: number
      accepted_spec_revision: number
      snapshot_sha256: string
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ quote: QuoteRow; event: QuoteEventRow }> {
    const quote = await this.retrieveQuoteOrThrow(input.quote_id, context)
    if (input.actor.kind !== "customer" || input.actor.id !== quote.owner_customer_id) {
      notFound("QUOTE_NOT_FOUND")
    }
    if (quote.status !== "sent") conflict("QUOTE_NOT_SENT")
    if (quote.aggregate_version !== input.expected_aggregate_version) {
      conflict("STALE_STATE")
    }
    if (quote.spec_revision !== input.accepted_spec_revision) {
      conflict("STALE_SPEC_REVISION")
    }
    if (!quote.snapshot_sha256 || !digestsMatch(quote.snapshot_sha256, input.snapshot_sha256)) {
      conflict("PRICE_DRIFT")
    }
    if (quote.expires_at && quote.expires_at.getTime() <= Date.now()) {
      conflict("QUOTE_EXPIRED")
    }
    if (!quote.total_minor || quote.total_minor <= 0) conflict("PRICE_MISSING")

    const event = await this.casAndAppend_(
      {
        quote,
        expectedStatus: "sent",
        expectedVersion: input.expected_aggregate_version,
        toStatus: "accepted",
        actor: input.actor,
        eventType: "quote_accepted",
        message: null,
      },
      context,
    )

    const manager = context.transactionManager as EntityManager
    await manager.nativeUpdate(
      "quote",
      { id: quote.id, status: "accepted" },
      { accepted_at: new Date(), updated_at: new Date() },
    )

    return { quote: await this.retrieveQuoteOrThrow(quote.id, context), event }
  }

  @InjectManager()
  async markQuoteConverted(
    input: { quote_id: string; expected_aggregate_version: number; actor: QuoteActor },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ quote: QuoteRow; event: QuoteEventRow }> {
    return await this.markQuoteConverted_(input, context)
  }

  @InjectTransactionManager()
  protected async markQuoteConverted_(
    input: { quote_id: string; expected_aggregate_version: number; actor: QuoteActor },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<{ quote: QuoteRow; event: QuoteEventRow }> {
    const quote = await this.retrieveQuoteOrThrow(input.quote_id, context)

    // The guard table allows this edge for a customer only, and this is the edge
    // that publishes money: it turns an accepted price into a cart. The actor
    // must be that customer (a foreign one answers the same 404 as a missing
    // one, decided before any status comparison so it cannot be used as an
    // oracle). A `system` allowance is deliberately absent — no production
    // caller converts as system, and granting it would let any internal actor
    // convert a stranger's quote by id.
    if (input.actor.kind !== "customer") {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ACTOR")
    }
    if (input.actor.id !== quote.owner_customer_id) {
      notFound("QUOTE_NOT_FOUND")
    }

    if (quote.status !== "accepted") conflict("QUOTE_NOT_ACCEPTED")
    if (quote.aggregate_version !== input.expected_aggregate_version) {
      conflict("STALE_STATE")
    }

    const event = await this.casAndAppend_(
      {
        quote,
        expectedStatus: "accepted",
        expectedVersion: input.expected_aggregate_version,
        toStatus: "converted",
        actor: input.actor,
        eventType: "quote_converted",
        message: null,
      },
      context,
    )

    const manager = context.transactionManager as EntityManager
    await manager.nativeUpdate(
      "quote",
      { id: quote.id, status: "converted" },
      { converted_at: new Date(), updated_at: new Date() },
    )

    return { quote: await this.retrieveQuoteOrThrow(quote.id, context), event }
  }

  /* --------------------------------------------------------------------- *
   * Expiry sweeps (§9.7 item 2578)
   * --------------------------------------------------------------------- */

  @InjectManager()
  async expireQuotesBefore(
    cutoff: Date,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteRow[]> {
    return await this.expireQuotesBefore_(cutoff, context)
  }

  @InjectTransactionManager()
  protected async expireQuotesBefore_(
    cutoff: Date,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteRow[]> {
    const candidates: QuoteRow[] = await this.quoteRepository_.find(
      {
        where: { status: "sent", expires_at: { $lte: cutoff } },
        orderBy: { created_at: "ASC" },
        take: 200,
      },
      context,
    )

    const expired: QuoteRow[] = []
    for (const quote of candidates) {
      try {
        await this.casAndAppend_(
          {
            quote,
            expectedStatus: "sent",
            expectedVersion: quote.aggregate_version,
            toStatus: "expired",
            actor: { kind: "system", id: "expire-quotes", roles: [] },
            eventType: "status:expired",
            message: null,
          },
          context,
        )
        expired.push(await this.retrieveQuoteOrThrow(quote.id, context))
      } catch (error) {
        // A concurrent acceptance wins; the sweep skips the row rather than
        // overwriting a decision the customer made first.
        if (!(error instanceof MedusaError)) throw error
      }
    }

    return expired
  }

  /** Offers that will lapse inside a window, for the expiring-email sweep. */
  @InjectManager()
  async listQuotesExpiringBetween(
    from: Date,
    to: Date,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteRow[]> {
    if (
      !(from instanceof Date) ||
      Number.isNaN(from.getTime()) ||
      !(to instanceof Date) ||
      Number.isNaN(to.getTime())
    ) {
      invalid("INVALID_EXPIRY_WINDOW")
    }
    return await this.quoteRepository_.find(
      {
        where: { status: "sent", expires_at: { $gt: from, $lte: to } },
        orderBy: { expires_at: "ASC" },
        take: 500,
      },
      context,
    )
  }

  /** Unfinalized intents past their own expiry, with the keys to purge. */
  @InjectManager()
  async expireAssetsBefore(
    cutoff: Date,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteAssetRow[]> {
    return await this.expireAssetsBefore_(cutoff, context)
  }

  @InjectTransactionManager()
  protected async expireAssetsBefore_(
    cutoff: Date,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteAssetRow[]> {
    const candidates: QuoteAssetRow[] = await this.quoteAssetRepository_.find(
      {
        where: {
          // `abandoned` is what a replacement intent leaves behind. The row is
          // dead the moment its successor exists, but a browser PUT that landed
          // first left bytes in staging, and nothing else ever selects an
          // abandoned row: the expiry sweep used to skip them, finalize refuses
          // them, and the restore gate is scoped to commissions. They keep their
          // original expiry, so this sweep collects them then (§8.7.3 K).
          state: { $in: ["intent", "uploaded", "abandoned"] },
          intent_expires_at: { $lte: cutoff },
        },
        orderBy: { created_at: "ASC" },
        take: 200,
      },
      context,
    )

    const manager = context.transactionManager as EntityManager
    const expired: QuoteAssetRow[] = []
    for (const asset of candidates) {
      const affected: number = await manager.nativeUpdate(
        "quote_asset",
        { id: asset.id, state: asset.state },
        { state: "expired", updated_at: new Date() },
      )
      if (affected !== 1) continue
      expired.push(await this.retrieveAssetOrThrow(asset.id, context))
    }

    return expired
  }

  /**
   * Retention candidates (§9.7 item 2578, §8.7.3 K), read-only.
   *
   * Two classes, selected from the plan's table: a rejected model past 7 days,
   * and an accepted model whose quote converted more than 24 months ago.
   *
   * Reading and deleting are separate on purpose: the workflow purges bytes
   * first and only tombstones a row whose objects are gone, so a failed delete
   * leaves the row exactly as it was and the next tick selects it again. A
   * `rejected > expired` mutation here would strand that row outside both
   * queries.
   *
   * No duration is decided here: the cutoffs arrive from `quoteRetentionCutoffs`,
   * which is gated by the legal-review flag. This method only answers "which
   * rows are past the cutoff it was given".
   */
  @InjectManager()
  async listRetainedAssets(
    input: { rejected_before: Date; converted_before: Date; limit?: number },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteAssetRow[]> {
    return await this.listRetainedAssets_(input, context)
  }

  @InjectTransactionManager()
  protected async listRetainedAssets_(
    input: { rejected_before: Date; converted_before: Date; limit?: number },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteAssetRow[]> {
    const rejectBefore = input.rejected_before
    const convertedBefore = input.converted_before
    if (
      !(rejectBefore instanceof Date) ||
      Number.isNaN(rejectBefore.getTime()) ||
      !(convertedBefore instanceof Date) ||
      Number.isNaN(convertedBefore.getTime())
    ) {
      invalid("INVALID_RETENTION_CUTOFF")
    }

    const limit = Math.min(Math.max(input.limit ?? 200, 1), 500)

    const rejected: QuoteAssetRow[] = await this.quoteAssetRepository_.find(
      {
        where: { state: "rejected", updated_at: { $lte: rejectBefore } },
        orderBy: { created_at: "ASC" },
        take: limit,
      },
      context,
    )

    // An accepted model is only retained relative to its quote's conversion, so
    // the quotes are resolved first and the assets read by their ids.
    const settledQuotes: { id: string }[] = await this.quoteRepository_.find(
      {
        where: { converted_at: { $ne: null, $lte: convertedBefore } },
        fields: ["id"],
        take: limit,
      },
      context,
    )
    const quoteIds = settledQuotes.map((row) => row.id)
    const accepted: QuoteAssetRow[] =
      quoteIds.length === 0
        ? []
        : await this.quoteAssetRepository_.find(
            {
              where: { quote_id: { $in: quoteIds }, state: "accepted" },
              orderBy: { created_at: "ASC" },
              take: limit,
            },
            context,
          )

    return [...rejected, ...accepted]
  }

  /**
   * Tombstone a retained asset after its bytes are gone, with one audit event.
   *
   * CASed on the state it was read in, so a concurrent customer replacement
   * cannot be erased by a sweep that decided a second earlier. The quote row,
   * its snapshot and its analysis are untouched: erasure applies to the
   * customer's file, not to the record that they once asked for a quote.
   */
  @InjectManager()
  async tombstoneRetainedAsset(
    assetId: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteAssetRow> {
    return await this.tombstoneRetainedAsset_(assetId, context)
  }

  @InjectTransactionManager()
  protected async tombstoneRetainedAsset_(
    assetId: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteAssetRow> {
    const asset = await this.retrieveAssetOrThrow(assetId, context)
    if (asset.state !== "rejected" && asset.state !== "accepted") {
      conflict("ASSET_NOT_RETAINABLE")
    }

    const quote = await this.retrieveQuoteOrThrow(asset.quote_id, context)
    const manager = context.transactionManager as EntityManager
    const affected: number = await manager.nativeUpdate(
      "quote_asset",
      { id: asset.id, state: asset.state },
      { state: "deleted", updated_at: new Date() },
    )
    if (affected !== 1) conflict("STALE_ASSET")

    await this.appendEvent_(
      {
        quote_id: quote.id,
        eventType: "asset_retention_deleted",
        fromStatus: quote.status,
        toStatus: quote.status,
        actor: { kind: "system", id: "quote-retention", roles: [] },
        aggregateVersion: quote.aggregate_version,
        specRevision: quote.spec_revision,
        privateNote: `asset_retention_deleted asset=${asset.id}`,
      },
      context,
    )

    return await this.retrieveAssetOrThrow(asset.id, context)
  }

  /** Tombstone an asset once its bytes are gone; a failure leaves the row. */
  @InjectManager()
  async tombstoneAsset(
    assetId: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteAssetRow> {
    return await this.tombstoneAsset_(assetId, context)
  }

  @InjectTransactionManager()
  protected async tombstoneAsset_(
    assetId: string,
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteAssetRow> {
    const asset = await this.retrieveAssetOrThrow(assetId, context)
    if (asset.state !== "expired") conflict("ASSET_NOT_EXPIRED")
    const manager = context.transactionManager as EntityManager
    const affected: number = await manager.nativeUpdate(
      "quote_asset",
      { id: asset.id, state: "expired" },
      { state: "deleted", updated_at: new Date() },
    )
    if (affected !== 1) conflict("STALE_ASSET")
    return await this.retrieveAssetOrThrow(asset.id, context)
  }

  /* --------------------------------------------------------------------- *
   * Audit trail
   * --------------------------------------------------------------------- */

  protected async appendEvent_(
    input: {
      quote_id: string
      eventType: string
      fromStatus: QuoteStatus | null
      toStatus: QuoteStatus | null
      actor: QuoteActor
      aggregateVersion: number
      specRevision: number
      message?: string | null
      /** Staff-only; the customer projection never selects this column. */
      privateNote?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {},
  ): Promise<QuoteEventRow> {
    const [event] = await this.quoteEventRepository_.create(
      [
        {
          quote_id: input.quote_id,
          event_type: input.eventType,
          from_status: input.fromStatus,
          to_status: input.toStatus,
          actor_type: input.actor.kind,
          actor_id: input.actor.id,
          public_message: input.message ?? null,
          private_note: input.privateNote ?? null,
          aggregate_version: input.aggregateVersion,
          spec_revision: input.specRevision,
          occurred_at: new Date(),
        },
      ],
      context,
    )
    return event
  }
}

/**
 * The guard table must cover every edge in the contract. A missing entry is a
 * runtime refusal (`UNGUARDED_TRANSITION`), so this check runs at load: a table
 * edit that forgets a guard fails the first import, not the first customer.
 */
for (const from of Object.keys(QUOTE_TRANSITIONS) as QuoteStatus[]) {
  for (const to of QUOTE_TRANSITIONS[from]) {
    if (!QUOTE_TRANSITION_GUARDS[`${from}>${to}`]) {
      throw new Error(`UNGUARDED_QUOTE_TRANSITION ${from}>${to}`)
    }
  }
}

export default QuotesModuleService
