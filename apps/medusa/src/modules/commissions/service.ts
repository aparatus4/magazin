import {
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaError,
} from "@medusajs/framework/utils"
import { MedusaService } from "@medusajs/framework/utils"
import type { Context } from "@medusajs/framework/types"
import type { EntityManager } from "@medusajs/framework/mikro-orm/knex"

import {
  COMMISSION_TRANSITIONS,
  STAFF_ROLES,
  isCommissionTransitionAllowed,
  type CommissionAssetRole,
  type CommissionChargePurpose,
  type CommissionChargeStatus,
  type CommissionPriceSnapshot,
  type CommissionStatus,
  type StaffRole,
} from "@forma/contracts/commission"

import { Commission } from "./models/commission"
import { CommissionAsset } from "./models/commission-asset"
import {
  decideUploadQuota,
  quotaExceeded,
  quotaWindowStart,
} from "../../lib/media/upload-quota"
import { CommissionCharge } from "./models/commission-charge"
import { CommissionEvent } from "./models/commission-event"
import {
  TERMINAL_COMMISSION_STATUSES,
  isSupportedMarketingConsentVersion,
  isTerminalCommissionStatus,
  retentionDeadlineFor,
} from "../../config/commission-consent"
import {
  PUBLIC_GALLERY_LIMIT,
  decideMarketingPublication,
  isPubliclyPublished,
} from "../../lib/commissions/marketing"

/** The actor recorded on an audit row the sweep writes on a customer's behalf. */
const RETENTION_ACTOR: CommissionActor = {
  kind: "system",
  id: "retention-sweep",
  roles: [],
}

/**
 * The private-media worker: no session, no roles, identified by the signed
 * request that carried its result. Recorded on the scan audit rows so a swab of
 * the trail says which side decided a file was clean.
 */
export const MEDIA_WORKER_ACTOR: CommissionActor = {
  kind: "worker",
  id: "private-media-worker",
  roles: [],
}

/**
 * Who may publish a photograph for marketing (§11 D-39 decision 7).
 *
 * Publication is a studio/business act. An artist may preview proofs and send
 * them to a customer, but showing the work in public is a decision the studio
 * makes; `ops` runs the studio and `admin` may do everything.
 */
export const MARKETING_PUBLISH_ROLES: StaffRole[] = ["ops", "admin"]

/* ------------------------------------------------------------------------- *
 * Row shapes
 *
 * The service factory returns untyped rows; these interfaces are the module's
 * own reading of its tables. Every field the code mutates is declared here so a
 * schema change breaks the typecheck instead of silently writing `undefined`.
 * ------------------------------------------------------------------------- */

export type CommissionRow = {
  id: string
  owner_customer_id: string
  status: CommissionStatus
  subject_type: string
  style_key: string
  size_key: string
  finish_key: string
  plinth_key: string | null
  gift_note: string | null
  requested_deadline: Date | null
  assigned_user_id: string | null
  aggregate_version: number
  proof_revision: number
  pricing_version: string | null
  currency_code: string | null
  total_minor: number | null
  deposit_minor: number | null
  balance_minor: number | null
  pricing_snapshot: CommissionPriceSnapshot | null
  snapshot_sha256: string | null
  retention_deadline: Date | null
  /** Anonymous analytics id from the consenting browser (D-42); never projected. */
  analytics_id: string | null
}

export type CommissionAssetRow = {
  id: string
  commission_id: string
  public_asset_id: string
  role: CommissionAssetRole
  staging_key: string | null
  quarantine_key: string | null
  object_key: string | null
  display_filename: string
  content_type: string
  claimed_byte_size: number
  byte_size: number | null
  client_sha256_claim: string | null
  sha256: string | null
  state:
    | "intent"
    | "uploaded"
    | "quarantined"
    | "processing"
    | "available"
    | "rejected"
    | "deleted"
    | "expired"
  intent_expires_at: Date | null
  finalized_at: Date | null
  finalize_attempt_count: number
  sign_count: number
  virus_scan_state: "pending" | "clean" | "infected" | "error"
  virus_scanner_version: string | null
  virus_scan_completed_at: Date | null
  consent_version: string | null
  consent_at: Date | null
  marketing_consent_version: string | null
  marketing_consent_at: Date | null
  /** The worker's normalized preview — private, not publication state. */
  preview_key: string | null
  /** Publication state: set only by a consent-checked publish. */
  public_derivative_key: string | null
  marketing_published_at: Date | null
  marketing_display_name: string | null
  retention_deadline: Date | null
  proof_revision: number | null
}

export type CommissionChargeRow = {
  id: string
  commission_id: string
  purpose: CommissionChargePurpose
  status: CommissionChargeStatus
  amount_minor: number
  amount_captured_minor: number | null
  currency_code: string
  pricing_version: string
  pricing_snapshot: unknown
  snapshot_sha256: string
  payment_collection_id: string | null
  payment_session_id: string | null
  payment_id: string | null
  provider_payment_id: string | null
  commission_aggregate_version_at_creation: number
  paid_at: Date | null
  disputed_at: Date | null
  payment_hold: boolean
  mismatch_resolved_at: Date | null
}

export type CommissionEventRow = {
  id: string
  commission_id: string
  event_type: string
  from_status: string | null
  to_status: string | null
  actor_type: "customer" | "user" | "system" | "worker"
  actor_id: string | null
  payment_event_key: string | null
  public_message: string | null
  private_note: string | null
  aggregate_version: number
  proof_revision: number
}

/* ------------------------------------------------------------------------- *
 * Actor
 * ------------------------------------------------------------------------- */

/**
 * Derived from the authenticated request context (or, for the reconciler, the
 * system/worker kind). Never from a payload: `actor_type` in a request body is a
 * bug (§8.7.3 G6).
 */
export type CommissionActor = {
  kind: "customer" | "user" | "system" | "worker"
  id: string | null
  roles: StaffRole[]
}

type TransitionGuard = {
  actors: CommissionActor["kind"][]
  roles?: StaffRole[]
  pre?:
    | "cancellation_policy"
    | "deposit_captured"
    | "deposit_and_latest_proof"
    | "latest_proof"
    | "all_charges_settled"
}

/**
 * §8.7.3 G3. One entry per edge in `COMMISSION_TRANSITIONS`; the module refuses
 * to load a table that has drifted (asserted by the unit test).
 */
export const COMMISSION_TRANSITION_GUARDS: Record<string, TransitionGuard> = {
  "brief_received>review": { actors: ["user"], roles: ["artist", "admin"] },
  "brief_received>cancelled": {
    actors: ["user"],
    roles: ["finance", "admin"],
    pre: "cancellation_policy",
  },
  "review>quote_sent": { actors: ["user"], roles: ["finance", "admin"] },
  "review>cancelled": {
    actors: ["user"],
    roles: ["finance", "admin"],
    pre: "cancellation_policy",
  },
  "quote_sent>review": { actors: ["user"], roles: ["finance", "admin"] },
  "quote_sent>deposit_pending": {
    actors: ["user"],
    roles: ["finance", "admin"],
  },
  "quote_sent>cancelled": {
    actors: ["user"],
    roles: ["finance", "admin"],
    pre: "cancellation_policy",
  },
  "deposit_pending>sculpting": {
    actors: ["system", "user"],
    roles: ["finance", "admin"],
    pre: "deposit_captured",
  },
  "deposit_pending>cancelled": {
    actors: ["user"],
    roles: ["finance", "admin"],
    pre: "cancellation_policy",
  },
  "sculpting>proof_sent": {
    actors: ["user"],
    roles: ["artist", "admin"],
    pre: "deposit_and_latest_proof",
  },
  "sculpting>cancelled": {
    actors: ["user"],
    roles: ["finance", "admin"],
    pre: "cancellation_policy",
  },
  "proof_sent>approved": { actors: ["customer"], pre: "latest_proof" },
  "proof_sent>changes_requested": { actors: ["customer"], pre: "latest_proof" },
  "proof_sent>cancelled": {
    actors: ["user"],
    roles: ["finance", "admin"],
    pre: "cancellation_policy",
  },
  "changes_requested>sculpting": {
    actors: ["user"],
    roles: ["artist", "admin"],
    pre: "deposit_captured",
  },
  "changes_requested>cancelled": {
    actors: ["user"],
    roles: ["finance", "admin"],
    pre: "cancellation_policy",
  },
  "approved>printing": {
    actors: ["user"],
    roles: ["artist", "admin"],
    pre: "deposit_captured",
  },
  "approved>cancelled": {
    actors: ["user"],
    roles: ["finance", "admin"],
    pre: "cancellation_policy",
  },
  "printing>finishing": {
    actors: ["user"],
    roles: ["artist", "admin"],
    pre: "deposit_captured",
  },
  "printing>cancelled": {
    actors: ["user"],
    roles: ["finance", "admin"],
    pre: "cancellation_policy",
  },
  "finishing>balance_pending": {
    actors: ["user"],
    roles: ["finance", "admin"],
    pre: "deposit_captured",
  },
  "finishing>shipped": {
    actors: ["user"],
    roles: ["ops", "admin"],
    pre: "all_charges_settled",
  },
  "finishing>cancelled": {
    actors: ["user"],
    roles: ["finance", "admin"],
    pre: "cancellation_policy",
  },
  "balance_pending>shipped": {
    actors: ["user"],
    roles: ["ops", "admin"],
    pre: "all_charges_settled",
  },
  "balance_pending>cancelled": {
    actors: ["user"],
    roles: ["finance", "admin"],
    pre: "cancellation_policy",
  },
}

/**
 * D-5 — cancellation/refund policy (recorded in PLAN.md §11, 2026-12-02).
 *
 * Staff-only: `finance` or `admin` may cancel at any stage before shipment;
 * shipment (`shipped`) is terminal, so every `>cancelled` edge is inside the
 * window. The customer asks through support and a staff member runs the
 * command — there is no self-serve cancel.
 *
 * Cancellation never refunds automatically. Finance refunds a captured charge
 * per case: in full when the commission is cancelled before sculpting starts,
 * not at all once sculpting has begun. Any charge that was never captured
 * (requires_payment/processing/authorized) is voided as part of the
 * cancellation — no money moved, so nothing to refund.
 */
export const CANCELLATION_POLICY = {
  approved: true,
  roles: ["finance", "admin"] as const,
  refunds: "never-automatic",
  captured_refund: "full-before-sculpting-none-after",
  open_charges: "voided",
} as const

export const CANCELLATION_POLICY_APPROVED = CANCELLATION_POLICY.approved

/** Charge states that hold no captured money and can be voided on cancel. */
export const VOIDABLE_CHARGE_STATUSES = [
  "requires_payment",
  "processing",
  "authorized",
] as const

function conflict(message: string): never {
  throw new MedusaError(MedusaError.Types.CONFLICT, message)
}

function notFound(message: string): never {
  throw new MedusaError(MedusaError.Types.NOT_FOUND, message)
}

function forbidden(message: string): never {
  throw new MedusaError(MedusaError.Types.FORBIDDEN, message)
}

function isActiveCharge(charge: CommissionChargeRow): boolean {
  return !["canceled", "expired", "mismatch_resolved"].includes(charge.status)
}

/**
 * PostgreSQL 23505, however many wrappers sit between us and the driver.
 * MikroORM surfaces the driver error either as `code` or under `driverError`.
 */
function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const candidate = current as { code?: unknown; driverError?: unknown; cause?: unknown }
    if (candidate.code === "23505") return true
    current = candidate.driverError ?? candidate.cause
  }
  /**
   * Medusa's `dbErrorMapper` usually replaces the raw 23505 with a
   * `MedusaError` (`__isMedusaError`, type `invalid_data`) whose message is
   * "<model> with <fields> already exists", so a driver-code walk alone misses
   * it — the concurrent-checkout gate caught that: the losing create answered a
   * generic 400 instead of the coded 409 the retry path depends on. The message
   * test is narrow to this table's own unique indexes so a validation refusal
   * can never be mistaken for a race.
   */
  const translated = error as { __isMedusaError?: unknown; type?: unknown; message?: unknown }
  return (
    translated?.__isMedusaError === true &&
    translated.type === "invalid_data" &&
    typeof translated.message === "string" &&
    /commission charge with .* already exists/i.test(translated.message)
  )
}

/**
 * The payment-truth system path (reconciler, subscriber, mismatch flagging):
 * the system/worker actor, or a finance/admin user acting with the same
 * authority. A customer actor can never drive it.
 */
function assertSystemOrFinanceActor(actor: CommissionActor): void {
  if (actor.kind === "customer") {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ACTOR")
  }
  if (
    (actor.kind === "user" || actor.kind === "system") &&
    !actor.roles.includes("finance") &&
    !actor.roles.includes("admin")
  ) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ROLE")
  }
}

/** Finance/admin accountability path: holds, hold clearing, mismatch resolution. */
function assertFinanceActor(actor: CommissionActor): void {
  if (actor.kind !== "user") {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FINANCE_ONLY")
  }
  if (!actor.roles.includes("finance") && !actor.roles.includes("admin")) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FINANCE_ONLY")
  }
}

type InjectedDependencies = {
  baseRepository: any
  commissionRepository: any
  commissionAssetRepository: any
  commissionChargeRepository: any
  commissionEventRepository: any
}

class CommissionsModuleService extends MedusaService({
  Commission,
  CommissionAsset,
  CommissionCharge,
  CommissionEvent,
}) {
  protected baseRepository_: any
  protected commissionRepository_: any
  protected commissionAssetRepository_: any
  protected commissionChargeRepository_: any
  protected commissionEventRepository_: any

  constructor(dependencies: InjectedDependencies) {
    super(...arguments)
    this.baseRepository_ = dependencies.baseRepository
    this.commissionRepository_ = dependencies.commissionRepository
    this.commissionAssetRepository_ = dependencies.commissionAssetRepository
    this.commissionChargeRepository_ = dependencies.commissionChargeRepository
    this.commissionEventRepository_ = dependencies.commissionEventRepository
  }

  /* --------------------------------------------------------------------- *
   * Reads
   * --------------------------------------------------------------------- */

  @InjectManager()
  async retrieveCommissionOrThrow(
    id: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionRow> {
    const [row] = await this.commissionRepository_.find({ where: { id } }, context)
    if (!row) notFound("COMMISSION_NOT_FOUND")
    return row
  }

  /**
   * The append-only trail, oldest first.
   *
   * `id` is the tiebreaker and not decoration: several events can land inside the
   * same millisecond (a scan audit row and the transition that follows it), and a
   * `created_at`-only sort then returns them in whatever order the planner likes
   * — which reads as a version going backwards. Medusa ids are ULIDs, so their
   * lexicographic order is the order they were created.
   */
  @InjectManager()
  async listCommissionEventsFor(
    commissionId: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionEventRow[]> {
    return await this.commissionEventRepository_.find(
      { where: { commission_id: commissionId }, orderBy: { created_at: "ASC", id: "ASC" } },
      context
    )
  }

  @InjectManager()
  async listChargesFor(
    commissionId: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionChargeRow[]> {
    return await this.commissionChargeRepository_.find(
      { where: { commission_id: commissionId }, orderBy: { created_at: "ASC" } },
      context
    )
  }

  @InjectManager()
  async retrieveChargeOrThrow(
    id: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionChargeRow> {
    const [row] = await this.commissionChargeRepository_.find({ where: { id } }, context)
    if (!row) notFound("CHARGE_NOT_FOUND")
    return row
  }

  /**
   * The one active charge per purpose (the partial unique index is the
   * backstop). A `mismatch` charge keeps blocking until finance resolves it.
   */
  @InjectManager()
  async retrieveActiveCharge(
    commissionId: string,
    purpose: CommissionChargePurpose,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionChargeRow | null> {
    const rows: CommissionChargeRow[] =
      await this.commissionChargeRepository_.find(
        { where: { commission_id: commissionId, purpose } },
        context
      )
    return rows.find(isActiveCharge) ?? null
  }

  @InjectManager()
  async listActiveChargesByState(
    states: CommissionChargeStatus[],
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionChargeRow[]> {
    if (states.length === 0) return []
    return await this.commissionChargeRepository_.find(
      {
        where: { status: { $in: states } },
        orderBy: { created_at: "ASC" },
        take: 500,
      },
      context
    )
  }

  @InjectManager()
  async listAssets(
    commissionId: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow[]> {
    return await this.commissionAssetRepository_.find(
      { where: { commission_id: commissionId }, orderBy: { created_at: "ASC" } },
      context
    )
  }

  /**
   * Every asset row, paged by keyset (`id > after_id`), for the restore gate.
   *
   * Keyset rather than skip/limit: the sweep can delete a row between two pages,
   * and with an offset that shifts a live row past the window — the reconciler
   * then reads an object whose row it skipped and calls it an orphan.
   */
  @InjectManager()
  async listAssetsForReconciliation(
    input: { take?: number; after_id?: string } = {},
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow[]> {
    const take = Math.min(Math.max(input.take ?? 500, 1), 1000)
    return await this.commissionAssetRepository_.find(
      {
        ...(input.after_id ? { where: { id: { $gt: input.after_id } } } : {}),
        orderBy: { id: "ASC" },
        take,
      },
      context
    )
  }

  /**
   * The customer's private-storage usage inside one window (§8.7.3 I).
   *
   * Two reads rather than a join: an asset row knows its commission and a
   * commission knows its owner, and the module's repositories are the only way
   * in. A row is charged at `byte_size ?? claimed_byte_size` — a finalize that
   * never ran still reserved the bytes, and a rejected file still travelled.
   */
  @InjectManager()
  async ownerUploadUsage(
    input: { owner_customer_id: string; since: Date },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ objects: number; bytes: number }> {
    const commissions = await this.commissionRepository_.find(
      { where: { owner_customer_id: input.owner_customer_id } },
      context
    )
    if (commissions.length === 0) return { objects: 0, bytes: 0 }

    const assets = await this.commissionAssetRepository_.find(
      {
        where: {
          commission_id: { $in: commissions.map((commission) => commission.id) },
          created_at: { $gte: input.since },
        },
      },
      context
    )

    let bytes = 0
    for (const asset of assets) {
      bytes += asset.byte_size ?? asset.claimed_byte_size ?? 0
    }
    return { objects: assets.length, bytes }
  }

  @InjectManager()
  async listCommissionsForStaff(
    input: {
      status?: CommissionStatus
      assigned_user_id?: string
      due_before?: Date
      limit?: number
      offset?: number
    } = {},
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ commissions: CommissionRow[]; count: number }> {
    const where: Record<string, unknown> = {}
    if (input.status) where.status = input.status
    if (typeof input.assigned_user_id === "string" && input.assigned_user_id.length > 0) {
      where.assigned_user_id = input.assigned_user_id
    }
    if (input.due_before instanceof Date) {
      where.requested_deadline = { $lte: input.due_before }
    }

    const limit = Math.min(Math.max(input.limit ?? 20, 1), 100)
    const offset = Math.max(input.offset ?? 0, 0)

    const [commissions, count] = await this.commissionRepository_.findAndCount(
      {
        where,
        options: { limit, offset, orderBy: { created_at: "DESC" } },
      },
      context
    )
    return { commissions, count }
  }

  /**
   * The customer's own commissions, newest first.
   *
   * Scoped by `owner_customer_id` in the query itself, not in the caller: the
   * Store route passes the authenticated customer and nothing else, so a route
   * cannot widen the read by forgetting a filter. Bounded like the staff list.
   */
  @InjectManager()
  async listCommissionsForOwner(
    ownerCustomerId: string,
    input: { limit?: number; offset?: number } = {},
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ commissions: CommissionRow[]; count: number }> {
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 100)
    const offset = Math.max(input.offset ?? 0, 0)

    const [commissions, count] = await this.commissionRepository_.findAndCount(
      {
        where: { owner_customer_id: ownerCustomerId },
        options: { limit, offset, orderBy: { created_at: "DESC" } },
      },
      context
    )
    return { commissions, count }
  }

  @InjectManager()
  async retrieveAssetOrThrow(
    id: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    const [row] = await this.commissionAssetRepository_.find({ where: { id } }, context)
    if (!row) notFound("ASSET_NOT_FOUND")
    return row
  }

  /**
   * Asset lookup by the opaque id that appears in a URL (§8.7.3 C).
   *
   * The browser never carries a storage id or an object key: a delivery URL is
   * `/api/private/commissions/<public_asset_id>`, so this is the read the proxy
   * starts from. `public_asset_id` is unique and server-generated; a miss is the
   * same `ASSET_NOT_FOUND` the id-based read raises.
   */
  @InjectManager()
  async retrieveAssetByPublicId(
    publicAssetId: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    const [row] = await this.commissionAssetRepository_.find(
      { where: { public_asset_id: publicAssetId } },
      context
    )
    if (!row) notFound("ASSET_NOT_FOUND")
    return row
  }

  /* --------------------------------------------------------------------- *
   * Create
   * --------------------------------------------------------------------- */

  @InjectManager()
  async createCommission(
    input: {
      owner_customer_id: string
      subject_type: string
      style_key: string
      size_key: string
      finish_key: string
      plinth_key?: string | null
      gift_note?: string | null
      requested_deadline?: string | null
      consent_version: string
      /** Anonymous analytics id from the consenting browser (D-42); null when off. */
      analytics_id?: string | null
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionRow> {
    return await this.createCommission_(input, context)
  }

  @InjectTransactionManager()
  protected async createCommission_(
    input: {
      owner_customer_id: string
      subject_type: string
      style_key: string
      size_key: string
      finish_key: string
      plinth_key?: string | null
      gift_note?: string | null
      requested_deadline?: string | null
      consent_version: string
      /** Anonymous analytics id from the consenting browser (D-42); null when off. */
      analytics_id?: string | null
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionRow> {
    const [created] = await this.commissionRepository_.create(
      [
        {
          owner_customer_id: input.owner_customer_id,
          status: "brief_received",
          subject_type: input.subject_type,
          style_key: input.style_key,
          size_key: input.size_key,
          finish_key: input.finish_key,
          plinth_key: input.plinth_key ?? null,
          gift_note: input.gift_note ?? null,
          requested_deadline: input.requested_deadline ?? null,
          analytics_id: input.analytics_id ?? null,
          aggregate_version: 1,
          proof_revision: 0,
        },
      ],
      context
    )

    await this.appendEvent_(
      {
        commission_id: created.id,
        rule: "brief_received",
        fromStatus: null,
        toStatus: "brief_received",
        actor: input.actor,
        aggregateVersion: 1,
        proofRevision: 0,
      },
      context
    )

    return created
  }

  /* --------------------------------------------------------------------- *
   * The transition engine (§8.7.3 G3/G4)
   * --------------------------------------------------------------------- */

  /**
   * The only place `status` is written. Every caller supplies the status and
   * aggregate version it observed; a lost race returns `409 STALE_STATE`.
   */
  @InjectManager()
  async transitionCommission(
    input: {
      id: string
      expected_status: CommissionStatus
      expected_aggregate_version: number
      to_status: CommissionStatus
      actor: CommissionActor
      /** Customer-visible message recorded on the event. */
      reason?: string | null
      /** Staff-only note; never part of the customer DTO. */
      private_note?: string | null
      proof_revision?: number | null
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ commission: CommissionRow; event: CommissionEventRow }> {
    return await this.transitionCommission_(input, context)
  }

  @InjectTransactionManager()
  protected async transitionCommission_(
    input: {
      id: string
      expected_status: CommissionStatus
      expected_aggregate_version: number
      to_status: CommissionStatus
      actor: CommissionActor
      /** Customer-visible message recorded on the event. */
      reason?: string | null
      /** Staff-only note; never part of the customer DTO. */
      private_note?: string | null
      proof_revision?: number | null
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ commission: CommissionRow; event: CommissionEventRow }> {
    const current = await this.retrieveCommissionOrThrow(input.id, context)

    // Ownership before anything else. The guard table decides which *kind* of
    // actor may take an edge, but the proof edges (proof_sent>approved,
    // proof_sent>changes_requested) are customer-driven, so a kind check alone
    // would let any signed-in customer approve a stranger's sculpture. This is
    // the same uniform 404 `assertUploadAllowed` and `charge-checkout` answer,
    // and it runs before the status/version comparisons so a foreign caller
    // cannot use STALE_STATUS/STALE_STATE as an oracle for a commission that is
    // not theirs (§8.7.3 G2).
    if (input.actor.kind === "customer" && input.actor.id !== current.owner_customer_id) {
      notFound("COMMISSION_NOT_FOUND")
    }

    if (current.status !== input.expected_status) {
      conflict("STALE_STATUS")
    }
    if (current.aggregate_version !== input.expected_aggregate_version) {
      conflict("STALE_STATE")
    }

    const edge = `${input.expected_status}>${input.to_status}`
    if (!isCommissionTransitionAllowed(input.expected_status, input.to_status)) {
      conflict("ILLEGAL_TRANSITION")
    }

    const guard = COMMISSION_TRANSITION_GUARDS[edge]
    if (!guard) conflict("UNGUARDED_TRANSITION")

    if (!guard.actors.includes(input.actor.kind)) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "FORBIDDEN_ACTOR"
      )
    }
    if (guard.roles && !input.actor.roles.some((role) => guard.roles!.includes(role))) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ROLE")
    }
    // D-5: a cancellation is an audited finance decision, so the reason is part
    // of the record, not an optional note.
    if (input.to_status === "cancelled" && !input.reason?.trim()) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "CANCELLATION_REASON_REQUIRED"
      )
    }

    // Serialise the payment side of this edge before it is evaluated. The guard
    // that decides `deposit_captured` / `all_charges_settled` reads
    // `commission_charge` rows, while the status CAS below covers only the
    // commission row — and the charge writers (`setChargeHold_`,
    // `flagChargeMismatch_`, `applyChargeRefundState_`) never touch that row. A
    // hold or dispute that committed between the read and the CAS was therefore
    // invisible to both, so `deposit_pending > sculpting` could start production
    // on a disputed deposit and `finishing > shipped` could ship with an open
    // hold. Locking the charge rows makes those writers wait for this
    // transaction, so the verdict read under the lock is the verdict at commit.
    await this.lockChargePrecondition_(guard.pre, input.id, context)

    await this.assertPrecondition_(guard.pre, current, input, context)

    const nextVersion = input.expected_aggregate_version + 1
    const affected: number = await this.compareAndSetStatus_(
      {
        id: input.id,
        expectedStatus: input.expected_status,
        expectedVersion: input.expected_aggregate_version,
        toStatus: input.to_status,
        nextVersion,
      },
      context
    )
    if (affected !== 1) conflict("STALE_STATE")

    const event = await this.appendEvent_(
      {
        commission_id: input.id,
        rule: `status:${input.to_status}`,
        fromStatus: input.expected_status,
        toStatus: input.to_status,
        actor: input.actor,
        aggregateVersion: nextVersion,
        proofRevision: current.proof_revision,
        message: input.reason ?? null,
        privateNote: input.private_note ?? null,
      },
      context
    )

    await this.stampRetentionDeadline_(input.id, input.to_status, context)

    const commission = await this.retrieveCommissionOrThrow(input.id, context)
    return { commission, event }
  }

  /**
   * Starts the retention clock (§9.6, D-35).
   *
   * Runs inside the transition's own transaction, so a commission that reaches
   * a terminal state without a deadline is not a state the database can hold.
   * A customer who allowed promotional use gets `null` — no deadline, because
   * the permission is what keeps the photographs. The sweep re-checks that
   * permission on each asset anyway: a consent given *after* delivery must
   * protect the photographs, and a withdrawn one must not shield them.
   */
  private async stampRetentionDeadline_(
    id: string,
    toStatus: CommissionStatus,
    context: Context<EntityManager>
  ): Promise<void> {
    if (!isTerminalCommissionStatus(toStatus)) return

    const assets = await this.listAssets(id, context)
    const deadline = retentionDeadlineFor(new Date(), {
      promotionConsentActive: assets.some(
        (asset) =>
          asset.role === "source_photo" &&
          asset.marketing_consent_at !== null &&
          asset.state !== "deleted"
      ),
    })

    const manager = context.transactionManager as EntityManager
    await manager.nativeUpdate(
      "commission",
      { id },
      { retention_deadline: deadline, updated_at: new Date() }
    )
  }

  /**
   * Staff assignment (§9.6 Admin API "assign").
   *
   * Not a status transition — the lifecycle stays where it is — but it is still a
   * row mutation, so it takes a CAS on `aggregate_version` and appends an event.
   * A stale admin tab therefore cannot overwrite a newer decision, and the trail
   * answers "who assigned this and why" (§8.7.3 G4).
   *
   * Repeating the same assignment is a no-op: no version bump, no event, so a
   * double-click is not a fabricated audit entry.
   */
  @InjectManager()
  async assignCommission(
    input: {
      id: string
      /** `null` clears the assignment. */
      assigned_user_id: string | null
      expected_aggregate_version: number
      actor: CommissionActor
      reason?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ commission: CommissionRow; event: CommissionEventRow | null }> {
    return await this.assignCommission_(input, context)
  }

  @InjectTransactionManager()
  protected async assignCommission_(
    input: {
      id: string
      assigned_user_id: string | null
      expected_aggregate_version: number
      actor: CommissionActor
      reason?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ commission: CommissionRow; event: CommissionEventRow | null }> {
    if (input.actor.kind !== "user") {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ACTOR")
    }
    if (!input.actor.roles.includes("ops") && !input.actor.roles.includes("admin")) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ROLE")
    }

    const current = await this.retrieveCommissionOrThrow(input.id, context)
    if (["shipped", "cancelled"].includes(current.status)) {
      conflict("TERMINAL_COMMISSION")
    }
    if (current.aggregate_version !== input.expected_aggregate_version) {
      conflict("STALE_STATE")
    }

    let target: string | null = null
    if (input.assigned_user_id !== null) {
      const candidate = String(input.assigned_user_id).trim()
      if (candidate.length === 0 || candidate.length > 128) {
        throw new MedusaError(MedusaError.Types.INVALID_DATA, "INVALID_ASSIGNEE")
      }
      target = candidate
    }

    if (current.assigned_user_id === target) {
      return { commission: current, event: null }
    }

    const nextVersion = current.aggregate_version + 1
    const manager = context.transactionManager as EntityManager
    const affected: number = await manager.nativeUpdate(
      "commission",
      { id: input.id, aggregate_version: input.expected_aggregate_version },
      {
        assigned_user_id: target,
        aggregate_version: nextVersion,
        updated_at: new Date(),
      }
    )
    if (affected !== 1) conflict("STALE_STATE")

    const event = await this.appendEvent_(
      {
        commission_id: input.id,
        rule: target === null ? "assignment:cleared" : "assignment:assigned",
        fromStatus: current.status,
        toStatus: current.status,
        actor: input.actor,
        aggregateVersion: nextVersion,
        proofRevision: current.proof_revision,
        message: null,
        privateNote: input.reason ?? null,
      },
      context
    )

    const commission = await this.retrieveCommissionOrThrow(input.id, context)
    return { commission, event }
  }

  /**
   * Conditional update: one statement, so two concurrent callers cannot both
   * win. Returns the affected-row count.
   */
  private async compareAndSetStatus_(
    input: {
      id: string
      expectedStatus: CommissionStatus
      expectedVersion: number
      toStatus: CommissionStatus
      nextVersion: number
    },
    context: Context<EntityManager>
  ): Promise<number> {
    const manager = context.transactionManager as EntityManager
    // @transition: status CAS
    return await manager.nativeUpdate(
      "commission",
      {
        id: input.id,
        status: input.expectedStatus,
        aggregate_version: input.expectedVersion,
      },
      {
        status: input.toStatus,
        aggregate_version: input.nextVersion,
        updated_at: new Date(),
      }
    )
  }

  /**
   * `SELECT … FOR UPDATE` over the charge rows a payment precondition depends
   * on, taken before that precondition is read.
   *
   * The lock is what closes the window: the charge writers update these rows, so
   * they wait for this transaction, and the verdict `assertDepositCaptured_` /
   * `assertAllChargesSettled_` reach is the verdict at commit time rather than
   * one from before a hold landed.
   *
   * Known limit: `FOR UPDATE` locks the rows that exist. A charge INSERT that
   * commits while this transaction is open is invisible to the sum, so the
   * "verdict at commit" holds for every charge that already existed and not for
   * one created concurrently. `createCommissionCharge` is reached only through
   * `runChargeCheckout`, whose policy requires `deposit_pending`/`balance_pending`,
   * and the sum-guarded edges are not reachable from those states — so no
   * production path exploits it. A direct caller could; closing that needs
   * SERIALIZABLE or a commission-level lock in every writer.
   */
  private async lockChargePrecondition_(
    pre: TransitionGuard["pre"],
    commissionId: string,
    context: Context<EntityManager>
  ): Promise<void> {
    if (
      pre !== "deposit_captured" &&
      pre !== "deposit_and_latest_proof" &&
      pre !== "all_charges_settled"
    ) {
      return
    }

    const manager = context.transactionManager as EntityManager
    // Knex-style binding; the table name is the DML model's own.
    //
    // `manager.execute`, not `manager.getConnection().execute`: the latter runs
    // on a pooled connection with no transaction context (MikroORM only applies
    // `.transacting(ctx)` when the ctx is passed), so the row locks were released
    // the moment the statement returned and the race this exists to close stayed
    // open. `SqlEntityManager.execute` forwards the active transaction context.
    await manager.execute("select id from commission_charge where commission_id = ? for update", [
      commissionId,
    ])
  }

  private async assertPrecondition_(
    pre: TransitionGuard["pre"],
    commission: CommissionRow,
    input: { proof_revision?: number | null },
    context: Context<EntityManager>
  ): Promise<void> {
    switch (pre) {
      case undefined:
        return
      case "cancellation_policy":
        if (!CANCELLATION_POLICY_APPROVED) conflict("CANCELLATION_POLICY_UNDECIDED")
        return
      case "deposit_captured":
        await this.assertDepositCaptured_(commission, context)
        return
      case "latest_proof":
        this.assertLatestProof_(commission, input.proof_revision)
        return
      case "deposit_and_latest_proof":
        await this.assertDepositCaptured_(commission, context)
        this.assertLatestProof_(commission, input.proof_revision)
        return
      case "all_charges_settled":
        await this.assertAllChargesSettled_(commission, context)
        return
      default:
        conflict("UNGUARDED_TRANSITION")
    }
  }

  /**
   * Module-local half of §8.7.3 H4. The reconciler re-reads Medusa's Payment
   * first; this re-derives the same verdict from the charge rows so a stale or
   * forged row cannot advance production on its own.
   */
  private async assertDepositCaptured_(
    commission: CommissionRow,
    context: Context<EntityManager>
  ): Promise<void> {
    const deposit = await this.retrieveActiveCharge(commission.id, "deposit", context)
    if (!deposit) conflict("NOT_CAPTURED")
    // An open hold or dispute is the actionable reason the edge is blocked, so
    // it is reported before the status verdict: a refunded deposit is
    // `partially_refunded`/`refunded` *and* held, and telling finance
    // `PAYMENT_HOLD` is what they can act on (same order as
    // `assertAllChargesSettled_`).
    if (deposit.payment_hold || deposit.disputed_at) conflict("PAYMENT_HOLD")
    // `partially_refunded` is admitted only once the hold is gone: the refund
    // set the hold, so reaching here means finance accepted the shortfall in
    // an audited `clearChargeHold`. The gross capture is still asserted to
    // equal the deposit below, and a fully `refunded` charge (net zero) never
    // satisfies this edge. Every other status — mismatch, authorized,
    // processing, requires_payment — is `NOT_CAPTURED`.
    if (!["captured", "partially_refunded"].includes(deposit.status)) {
      conflict("NOT_CAPTURED")
    }
    if (
      deposit.amount_minor !== commission.deposit_minor ||
      deposit.amount_captured_minor !== deposit.amount_minor
    ) {
      conflict("AMOUNT_MISMATCH")
    }
    if (
      commission.currency_code &&
      deposit.currency_code !== commission.currency_code
    ) {
      conflict("CURRENCY_MISMATCH")
    }
  }

  private async assertAllChargesSettled_(
    commission: CommissionRow,
    context: Context<EntityManager>
  ): Promise<void> {
    const charges = await this.listChargesFor(commission.id, context)
    const active = charges.filter(isActiveCharge)
    if (active.length === 0) conflict("MISSING_PAYMENT")
    let captured = 0
    for (const charge of active) {
      if (charge.payment_hold || charge.disputed_at) conflict("PAYMENT_HOLD")
      if (charge.status !== "captured") conflict("PAYMENT_NOT_SETTLED")
      if (charge.amount_captured_minor !== charge.amount_minor) {
        conflict("AMOUNT_MISMATCH")
      }
      if (
        commission.currency_code &&
        charge.currency_code !== commission.currency_code
      ) {
        conflict("CURRENCY_MISMATCH")
      }
      captured += charge.amount_minor
    }
    if (commission.total_minor === null || captured !== commission.total_minor) {
      conflict("AMOUNT_MISMATCH")
    }
  }

  private assertLatestProof_(
    commission: CommissionRow,
    proofRevision: number | null | undefined
  ): void {
    if (commission.proof_revision <= 0) conflict("NO_PROOF")
    if (typeof proofRevision !== "number") conflict("PROOF_REVISION_REQUIRED")
    if (proofRevision !== commission.proof_revision) conflict("STALE_PROOF")
  }

  /* --------------------------------------------------------------------- *
   * Price snapshot (§9.6 set-commission-price)
   * --------------------------------------------------------------------- */

  @InjectManager()
  async setCommissionPrice(
    input: {
      id: string
      expected_aggregate_version: number
      snapshot: CommissionPriceSnapshot
      snapshot_sha256: string
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionRow> {
    return await this.setCommissionPrice_(input, context)
  }

  @InjectTransactionManager()
  protected async setCommissionPrice_(
    input: {
      id: string
      expected_aggregate_version: number
      snapshot: CommissionPriceSnapshot
      snapshot_sha256: string
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionRow> {
    if (
      input.actor.kind !== "user" ||
      (!input.actor.roles.includes("finance") &&
        !input.actor.roles.includes("admin"))
    ) {
      // Role enforcement lives here as well as in the workflow: a caller that
      // reaches the service directly still cannot price a commission.
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ROLE")
    }

    const current = await this.retrieveCommissionOrThrow(input.id, context)
    if (current.aggregate_version !== input.expected_aggregate_version) {
      conflict("STALE_STATE")
    }
    if (
      input.snapshot.deposit_minor + input.snapshot.balance_minor !==
      input.snapshot.total_minor
    ) {
      conflict("PRICE_SPLIT_MISMATCH")
    }

    const nextVersion = input.expected_aggregate_version + 1
    const manager = context.transactionManager as EntityManager
    const affected: number = await manager.nativeUpdate(
      "commission",
      {
        id: input.id,
        aggregate_version: input.expected_aggregate_version,
      },
      {
        pricing_version: input.snapshot.pricing_version,
        currency_code: input.snapshot.currency_code,
        total_minor: input.snapshot.total_minor,
        deposit_minor: input.snapshot.deposit_minor,
        balance_minor: input.snapshot.balance_minor,
        pricing_snapshot: input.snapshot,
        snapshot_sha256: input.snapshot_sha256,
        aggregate_version: nextVersion,
        updated_at: new Date(),
      }
    )
    if (affected !== 1) conflict("STALE_STATE")

    await this.appendEvent_(
      {
        commission_id: input.id,
        rule: "price:set",
        fromStatus: current.status,
        toStatus: current.status,
        actor: input.actor,
        aggregateVersion: nextVersion,
        proofRevision: current.proof_revision,
      },
      context
    )

    return await this.retrieveCommissionOrThrow(input.id, context)
  }

  /* --------------------------------------------------------------------- *
   * Proofs
   * --------------------------------------------------------------------- */

  /**
   * Bind a freshly available proof asset to a new revision and move the
   * commission to `proof_sent` in one transaction. The revision the customer
   * later approves is this number; a replacement proof invalidates it.
   */
  @InjectManager()
  async createProofRevision(
    input: {
      id: string
      expected_status: CommissionStatus
      expected_aggregate_version: number
      asset_id: string
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ commission: CommissionRow; proof_revision: number }> {
    return await this.createProofRevision_(input, context)
  }

  @InjectTransactionManager()
  protected async createProofRevision_(
    input: {
      id: string
      expected_status: CommissionStatus
      expected_aggregate_version: number
      asset_id: string
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ commission: CommissionRow; proof_revision: number }> {
    const current = await this.retrieveCommissionOrThrow(input.id, context)
    if (current.status !== input.expected_status) conflict("STALE_STATUS")
    if (current.aggregate_version !== input.expected_aggregate_version) {
      conflict("STALE_STATE")
    }
    // The plan's state machine has no `changes_requested > proof_sent` edge: the
    // artist restarts from `sculpting` (changes_requested > sculpting) and sends
    // the replacement from there. Accepting `changes_requested` here only ever
    // reached `UNGUARDED_TRANSITION`, so the guard table is followed instead.
    if (current.status !== "sculpting") {
      conflict("PROOF_NOT_ALLOWED")
    }
    const guard = COMMISSION_TRANSITION_GUARDS[`${current.status}>proof_sent`]
    if (!guard || !guard.roles) conflict("UNGUARDED_TRANSITION")
    if (!guard.actors.includes(input.actor.kind)) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ACTOR")
    }
    if (!input.actor.roles.some((role) => guard.roles!.includes(role))) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ROLE")
    }
    // `sculpting > proof_sent` is written here as well as through
    // `transitionCommission_`, and its guard is charge-derived
    // (`deposit_and_latest_proof`). Without the same lock a hold or dispute that
    // commits between the read and the CAS still sends the proof on a disputed
    // deposit.
    await this.lockChargePrecondition_("deposit_and_latest_proof", current.id, context)
    await this.assertDepositCaptured_(current, context)

    const asset = await this.retrieveAssetOrThrow(input.asset_id, context)
    if (asset.commission_id !== current.id) conflict("ASSET_NOT_OWNED")
    if (asset.role !== "proof") conflict("ASSET_NOT_PROOF")
    if (asset.state !== "available") conflict("ASSET_NOT_AVAILABLE")

    const nextRevision = current.proof_revision + 1
    const nextVersion = input.expected_aggregate_version + 1

    const manager = context.transactionManager as EntityManager
    // @transition: status CAS
    const affected: number = await manager.nativeUpdate(
      "commission",
      {
        id: current.id,
        status: input.expected_status,
        aggregate_version: input.expected_aggregate_version,
      },
      {
        status: "proof_sent",
        proof_revision: nextRevision,
        aggregate_version: nextVersion,
        updated_at: new Date(),
      }
    )
    if (affected !== 1) conflict("STALE_STATE")

    await this.commissionAssetRepository_.update(
      [{ entity: asset, update: { proof_revision: nextRevision } }],
      context
    )

    await this.appendEvent_(
      {
        commission_id: current.id,
        rule: "proof:sent",
        fromStatus: current.status,
        toStatus: "proof_sent",
        actor: input.actor,
        aggregateVersion: nextVersion,
        proofRevision: nextRevision,
      },
      context
    )

    const commission = await this.retrieveCommissionOrThrow(current.id, context)
    return { commission, proof_revision: nextRevision }
  }

  /* --------------------------------------------------------------------- *
   * Analytics consent (D-42)
   * --------------------------------------------------------------------- */

  /**
   * The customer withdrew analytics consent: detach the anonymous id from every
   * commission they own.
   *
   * Sending nothing further about a visitor who withdrew is the point of the
   * gate, and the id is the only thing that could attribute an event — so the
   * withdrawal has to reach the row the server-side events read. Called by
   * `POST /store/custom/commissions/analytics/withdraw`, which the same
   * middleware family protects as every other commission route (owner from the
   * auth context, never the body).
   *
   * The 500-row ceiling is a safety bound, not a paging contract: a customer
   * with more commissions than that is already outside the studio's capacity,
   * and a second withdrawal call clears the rest.
   */
  @InjectManager()
  async clearAnalyticsIdsForOwner(
    ownerCustomerId: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<number> {
    return await this.clearAnalyticsIdsForOwner_(ownerCustomerId, context)
  }

  @InjectTransactionManager()
  protected async clearAnalyticsIdsForOwner_(
    ownerCustomerId: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<number> {
    const rows = await this.commissionRepository_.find(
      { where: { owner_customer_id: ownerCustomerId }, take: 500 },
      context
    )

    const stale = rows.filter((row) => row.analytics_id !== null)
    if (stale.length === 0) return 0

    // `repository.update` runs `assign` + `persist` on loaded entities, which is
    // only flushed inside the `@InjectTransactionManager` wrapper above.
    await this.commissionRepository_.update(
      stale.map((entity) => ({ entity, update: { analytics_id: null } })),
      context
    )

    return stale.length
  }

  /* --------------------------------------------------------------------- *
   * Charges and payment mapping
   * --------------------------------------------------------------------- */

  @InjectManager()
  async createCommissionCharge(
    input: {
      commission_id: string
      purpose: CommissionChargePurpose
      amount_minor: number
      currency_code: string
      pricing_version: string
      pricing_snapshot: unknown
      snapshot_sha256: string
      commission_aggregate_version_at_creation: number
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionChargeRow> {
    /**
     * The catch has to sit **outside** the transaction. MikroORM flushes the
     * insert when `@InjectTransactionManager` commits, so a losing concurrent
     * create surfaces here rather than inside `createCommissionCharge_` — and a
     * driver-code check inside the transaction never sees it (the same shape the
     * staff-access grant probe found). Without this the double-click path
     * answered a generic invalid-data error instead of the coded 409 that tells
     * the caller to retry on the replay path.
     */
    try {
      return await this.createCommissionCharge_(input, context)
    } catch (error) {
      if (isUniqueViolation(error)) conflict("ACTIVE_CHARGE_EXISTS")
      throw error
    }
  }

  @InjectTransactionManager()
  protected async createCommissionCharge_(
    input: {
      commission_id: string
      purpose: CommissionChargePurpose
      amount_minor: number
      currency_code: string
      pricing_version: string
      pricing_snapshot: unknown
      snapshot_sha256: string
      commission_aggregate_version_at_creation: number
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionChargeRow> {
    const existing = await this.retrieveActiveCharge(
      input.commission_id,
      input.purpose,
      context
    )
    if (existing) conflict("ACTIVE_CHARGE_EXISTS")

    // The partial unique index is the real arbiter: two concurrent checkouts
    // both pass the read above, and the loser's insert fails with 23505. That
    // must answer the same coded 409 as the sequential case, not a generic 500,
    // so the caller's retry takes the replay path (H8).
    let created: CommissionChargeRow
    try {
      const [row] = await this.commissionChargeRepository_.create(
        [
          {
            commission_id: input.commission_id,
            purpose: input.purpose,
            status: "requires_payment",
            amount_minor: input.amount_minor,
            currency_code: input.currency_code,
            pricing_version: input.pricing_version,
            pricing_snapshot: input.pricing_snapshot,
            snapshot_sha256: input.snapshot_sha256,
            commission_aggregate_version_at_creation:
              input.commission_aggregate_version_at_creation,
          },
        ],
        context
      )
      created = row
    } catch (error) {
      if (isUniqueViolation(error)) conflict("ACTIVE_CHARGE_EXISTS")
      throw error
    }
    return created
  }

  /** Record the Payment Collection/Session a checkout created. */
  @InjectManager()
  async attachChargePaymentCollection(
    input: {
      charge_id: string
      payment_collection_id: string
      payment_session_id?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionChargeRow> {
    return await this.attachChargePaymentCollection_(input, context)
  }

  @InjectTransactionManager()
  protected async attachChargePaymentCollection_(
    input: {
      charge_id: string
      payment_collection_id: string
      payment_session_id?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionChargeRow> {
    const charge = await this.retrieveChargeOrThrow(input.charge_id, context)
    if (charge.payment_collection_id && charge.payment_collection_id !== input.payment_collection_id) {
      conflict("CHARGE_COLLECTION_MISMATCH")
    }
    const [updated] = await this.commissionChargeRepository_.update(
      [
        {
          entity: charge,
          update: {
            payment_collection_id: input.payment_collection_id,
            payment_session_id: input.payment_session_id ?? null,
            status:
              charge.status === "requires_payment" ? "processing" : charge.status,
          },
        },
      ],
      context
    )
    return updated
  }

  /**
   * Atomic charge claim (§8.7.3 H5). The CAS includes the collection, payment
   * and amount, so a payment observed against another collection — or for a
   * different amount — cannot be claimed as this charge's capture.
   */
  @InjectManager()
  async claimChargeCapture(
    input: {
      charge_id: string
      payment_collection_id: string
      payment_id: string
      provider_payment_id?: string | null
      amount_minor: number
      currency_code: string
      payment_event_key: string
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ charge: CommissionChargeRow; alreadyClaimed: boolean }> {
    return await this.claimChargeCapture_(input, context)
  }

  @InjectTransactionManager()
  protected async claimChargeCapture_(
    input: {
      charge_id: string
      payment_collection_id: string
      payment_id: string
      provider_payment_id?: string | null
      amount_minor: number
      currency_code: string
      payment_event_key: string
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ charge: CommissionChargeRow; alreadyClaimed: boolean }> {
    const charge = await this.retrieveChargeOrThrow(input.charge_id, context)

    if (charge.status === "captured") {
      if (
        charge.payment_id === input.payment_id &&
        charge.amount_captured_minor === input.amount_minor
      ) {
        return { charge, alreadyClaimed: true }
      }
      conflict("CHARGE_ALREADY_CAPTURED")
    }
    if (!["requires_payment", "processing", "authorized"].includes(charge.status)) {
      conflict("CHARGE_NOT_CLAIMABLE")
    }
    if (charge.payment_collection_id !== input.payment_collection_id) {
      conflict("CHARGE_COLLECTION_MISMATCH")
    }
    if (charge.amount_minor !== input.amount_minor) conflict("AMOUNT_MISMATCH")
    if (charge.currency_code !== input.currency_code) conflict("CURRENCY_MISMATCH")

    const manager = context.transactionManager as EntityManager
    // @transition: status CAS
    const affected: number = await manager.nativeUpdate(
      "commission_charge",
      {
        id: charge.id,
        status: charge.status,
        payment_collection_id: input.payment_collection_id,
      },
      {
        status: "captured",
        amount_captured_minor: input.amount_minor,
        payment_id: input.payment_id,
        provider_payment_id: input.provider_payment_id ?? null,
        paid_at: new Date(),
        updated_at: new Date(),
      }
    )
    if (affected !== 1) conflict("STALE_CHARGE")

    await this.appendEvent_(
      {
        commission_id: charge.commission_id,
        rule: `payment:captured:${charge.purpose}`,
        fromStatus: null,
        toStatus: null,
        actor: input.actor,
        aggregateVersion: (
          await this.retrieveCommissionOrThrow(charge.commission_id, context)
        ).aggregate_version,
        proofRevision: 0,
        paymentEventKey: input.payment_event_key,
      },
      context
    )

    return {
      charge: await this.retrieveChargeOrThrow(charge.id, context),
      alreadyClaimed: false,
    }
  }

  /** Finance-only bookkeeping: hold, dispute, mismatch or resolution. */
  @InjectManager()
  async updateChargeState(
    input: {
      charge_id: string
      status?: CommissionChargeStatus
      payment_hold?: boolean
      disputed_at?: Date | null
      mismatch_resolved_at?: Date | null
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionChargeRow> {
    return await this.updateChargeState_(input, context)
  }

  @InjectTransactionManager()
  protected async updateChargeState_(
    input: {
      charge_id: string
      status?: CommissionChargeStatus
      payment_hold?: boolean
      disputed_at?: Date | null
      mismatch_resolved_at?: Date | null
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionChargeRow> {
    if (!input.actor.roles.includes("finance") && !input.actor.roles.includes("admin")) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ROLE")
    }
    const charge = await this.retrieveChargeOrThrow(input.charge_id, context)
    const update: Record<string, unknown> = {}
    if (input.status !== undefined) update.status = input.status
    if (input.payment_hold !== undefined) update.payment_hold = input.payment_hold
    if (input.disputed_at !== undefined) update.disputed_at = input.disputed_at
    if (input.mismatch_resolved_at !== undefined) {
      update.mismatch_resolved_at = input.mismatch_resolved_at
    }
    if (Object.keys(update).length === 0) return charge
    const [updated] = await this.commissionChargeRepository_.update(
      [{ entity: charge, update }],
      context
    )
    return updated
  }

  /**
   * Voids one never-captured charge as part of a cancellation (D-5).
   *
   * Only `requires_payment|processing|authorized` charges are voidable: those
   * hold no money, so marking them `canceled` changes nothing financial. A
   * captured charge is deliberately refused — refunding it is a separate,
   * audited finance action, and cancellation never implies a refund.
   *
   * Idempotent: an already-`canceled` charge returns `alreadyVoided: true`
   * with no second event. The CAS on the status the caller read means a capture
   * that wins the race leaves this method answering `STALE_CHARGE` instead of
   * clobbering the capture.
   */
  @InjectManager()
  async voidOpenCharge(
    input: {
      charge_id: string
      /** Status the caller read; refuses if it changed in the meantime. */
      expected_status?: CommissionChargeStatus
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ charge: CommissionChargeRow; alreadyVoided: boolean }> {
    return await this.voidOpenCharge_(input, context)
  }

  @InjectTransactionManager()
  protected async voidOpenCharge_(
    input: {
      charge_id: string
      expected_status?: CommissionChargeStatus
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ charge: CommissionChargeRow; alreadyVoided: boolean }> {
    assertFinanceActor(input.actor)

    const charge = await this.retrieveChargeOrThrow(input.charge_id, context)
    if (charge.status === "canceled") {
      return { charge, alreadyVoided: true }
    }
    if (
      !(VOIDABLE_CHARGE_STATUSES as readonly string[]).includes(charge.status)
    ) {
      conflict("CHARGE_NOT_VOIDABLE")
    }
    if (input.expected_status && input.expected_status !== charge.status) {
      conflict("STALE_CHARGE")
    }

    const manager = context.transactionManager as EntityManager
    // @transition: status CAS
    const affected: number = await manager.nativeUpdate(
      "commission_charge",
      { id: charge.id, status: charge.status },
      { status: "canceled", updated_at: new Date() }
    )
    if (affected !== 1) conflict("STALE_CHARGE")

    const commission = await this.retrieveCommissionOrThrow(
      charge.commission_id,
      context
    )
    await this.appendEvent_(
      {
        commission_id: charge.commission_id,
        rule: `payment:voided:${charge.purpose}`,
        fromStatus: commission.status,
        toStatus: commission.status,
        actor: input.actor,
        aggregateVersion: commission.aggregate_version,
        proofRevision: commission.proof_revision,
        paymentEventKey: `void:${charge.id}`,
      },
      context
    )

    return {
      charge: await this.retrieveChargeOrThrow(charge.id, context),
      alreadyVoided: false,
    }
  }

  /* --------------------------------------------------------------------- *
   * System-path charge state (§8.7.3 H4/H6/H7)
   *
   * `updateChargeState` above stays the finance-only manual tool. The
   * helpers below are the payment-truth paths the reconciler and the
   * mismatch-resolution workflow drive: every write is a conditional
   * single-statement CAS inside the InjectManager/InjectTransactionManager
   * pair, and each one appends the audit event in the same transaction as
   * the row change. Payment truth is re-read by the caller (through
   * `readPaymentTruth`); these methods never invent a state of their own.
   * --------------------------------------------------------------------- */

  /** Read helper: the recorded result of a payment event identity (D6). */
  @InjectManager()
  async findEventByPaymentKey(
    payment_event_key: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionEventRow | null> {
    return await this.findEventByPaymentKey_(payment_event_key, context)
  }

  protected async findEventByPaymentKey_(
    payment_event_key: string,
    context: Context<EntityManager>
  ): Promise<CommissionEventRow | null> {
    const [row] = await this.commissionEventRepository_.find(
      { where: { payment_event_key }, take: 1 },
      context
    )
    return row ?? null
  }

  /**
   * Fail-closed mismatch flag (D5). Set by the system (reconciler or
   * subscriber) — or by finance/admin review — when Medusa Payment truth
   * disagrees with the charge. It blocks until `resolveChargeMismatch`.
   */
  @InjectManager()
  async flagChargeMismatch(
    input: {
      charge_id: string
      reason_code: string
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ charge: CommissionChargeRow; alreadyFlagged: boolean }> {
    return await this.flagChargeMismatch_(input, context)
  }

  @InjectTransactionManager()
  protected async flagChargeMismatch_(
    input: {
      charge_id: string
      reason_code: string
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ charge: CommissionChargeRow; alreadyFlagged: boolean }> {
    assertSystemOrFinanceActor(input.actor)

    const charge = await this.retrieveChargeOrThrow(input.charge_id, context)
    if (charge.status === "mismatch") {
      return { charge, alreadyFlagged: true }
    }
    if (["canceled", "expired", "mismatch_resolved"].includes(charge.status)) {
      conflict("CHARGE_NOT_FLAGGABLE")
    }

    const manager = context.transactionManager as EntityManager
    // @transition: status CAS
    const affected: number = await manager.nativeUpdate(
      "commission_charge",
      { id: charge.id, status: charge.status },
      { status: "mismatch", updated_at: new Date() }
    )
    if (affected !== 1) conflict("STALE_CHARGE")

    const commission = await this.retrieveCommissionOrThrow(
      charge.commission_id,
      context
    )
    await this.appendEvent_(
      {
        commission_id: charge.commission_id,
        rule: "payment:mismatch",
        fromStatus: commission.status,
        toStatus: commission.status,
        actor: input.actor,
        aggregateVersion: commission.aggregate_version,
        proofRevision: commission.proof_revision,
        message: input.reason_code,
      },
      context
    )

    return {
      charge: await this.retrieveChargeOrThrow(charge.id, context),
      alreadyFlagged: false,
    }
  }

  /**
   * Refund bookkeeping (H7). Recomputes the charge from the refund state the
   * caller re-read through Medusa: net captured zero means `refunded`, a
   * partial refund means `partially_refunded`, and either way the charge
   * carries a `payment_hold` that only a finance/admin workflow may clear.
   *
   * Idempotent on the refund identity: the `refund:<refund_id>` event key is
   * unique on `CommissionEvent`, so a replayed or overlapping reconciler tick
   * cannot write a second row.
   */
  @InjectManager()
  async applyChargeRefundState(
    input: {
      charge_id: string
      /** Captured minus refunded, in minor units, re-read from Medusa. */
      net_captured_minor: number
      refund_event_key: string
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ charge: CommissionChargeRow; alreadyRecorded: boolean }> {
    return await this.applyChargeRefundState_(input, context)
  }

  @InjectTransactionManager()
  protected async applyChargeRefundState_(
    input: {
      charge_id: string
      net_captured_minor: number
      refund_event_key: string
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ charge: CommissionChargeRow; alreadyRecorded: boolean }> {
    assertSystemOrFinanceActor(input.actor)

    const charge = await this.retrieveChargeOrThrow(input.charge_id, context)
    if (!["captured", "partially_refunded", "refunded"].includes(charge.status)) {
      conflict("CHARGE_NOT_REFUNDABLE")
    }

    const existing = await this.findEventByPaymentKey_(
      input.refund_event_key,
      context
    )
    if (existing) {
      return { charge, alreadyRecorded: true }
    }

    const toStatus: CommissionChargeStatus =
      input.net_captured_minor <= 0 ? "refunded" : "partially_refunded"

    const manager = context.transactionManager as EntityManager
    // CAS on the status just read (the refundable set was validated above).
    // A nested `$in` operator is not supportable here: `nativeUpdate` goes
    // through MikroORM's ObjectCriteriaNode, which dereferences entity
    // metadata for an operator object and throws on a raw table name.
    // @transition: status CAS
    const affected: number = await manager.nativeUpdate(
      "commission_charge",
      { id: charge.id, status: charge.status },
      {
        status: toStatus,
        payment_hold: true,
        updated_at: new Date(),
      }
    )
    if (affected !== 1) conflict("STALE_CHARGE")

    const commission = await this.retrieveCommissionOrThrow(
      charge.commission_id,
      context
    )
    await this.appendEvent_(
      {
        commission_id: charge.commission_id,
        rule: `payment:refunded:${charge.purpose}`,
        fromStatus: commission.status,
        toStatus: commission.status,
        actor: input.actor,
        aggregateVersion: commission.aggregate_version,
        proofRevision: commission.proof_revision,
        paymentEventKey: input.refund_event_key,
      },
      context
    )

    return {
      charge: await this.retrieveChargeOrThrow(charge.id, context),
      alreadyRecorded: false,
    }
  }

  /** Set a hold from the payment-truth path (H7): CAS, idempotent, audited. */
  @InjectManager()
  async setChargeHold(
    input: { charge_id: string; reason_code: string; actor: CommissionActor },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ charge: CommissionChargeRow; alreadyHeld: boolean }> {
    return await this.setChargeHold_(input, context)
  }

  @InjectTransactionManager()
  protected async setChargeHold_(
    input: { charge_id: string; reason_code: string; actor: CommissionActor },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<{ charge: CommissionChargeRow; alreadyHeld: boolean }> {
    assertSystemOrFinanceActor(input.actor)

    const charge = await this.retrieveChargeOrThrow(input.charge_id, context)
    if (charge.payment_hold) return { charge, alreadyHeld: true }

    const manager = context.transactionManager as EntityManager
    const affected: number = await manager.nativeUpdate(
      "commission_charge",
      { id: charge.id, payment_hold: false },
      { payment_hold: true, updated_at: new Date() }
    )
    if (affected !== 1) conflict("STALE_CHARGE")

    const commission = await this.retrieveCommissionOrThrow(
      charge.commission_id,
      context
    )
    await this.appendEvent_(
      {
        commission_id: charge.commission_id,
        rule: "payment:hold",
        fromStatus: commission.status,
        toStatus: commission.status,
        actor: input.actor,
        aggregateVersion: commission.aggregate_version,
        proofRevision: commission.proof_revision,
        message: input.reason_code,
      },
      context
    )

    return {
      charge: await this.retrieveChargeOrThrow(charge.id, context),
      alreadyHeld: false,
    }
  }

  /**
   * Clear a hold (H7): finance/admin only, after re-reading authoritative
   * Medusa state. The audit event records who cleared it and why.
   */
  @InjectManager()
  async clearChargeHold(
    input: { charge_id: string; note?: string | null; actor: CommissionActor },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionChargeRow> {
    return await this.clearChargeHold_(input, context)
  }

  @InjectTransactionManager()
  protected async clearChargeHold_(
    input: { charge_id: string; note?: string | null; actor: CommissionActor },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionChargeRow> {
    assertFinanceActor(input.actor)

    const charge = await this.retrieveChargeOrThrow(input.charge_id, context)
    if (!charge.payment_hold) return charge

    const manager = context.transactionManager as EntityManager
    const affected: number = await manager.nativeUpdate(
      "commission_charge",
      { id: charge.id, payment_hold: true },
      { payment_hold: false, updated_at: new Date() }
    )
    if (affected !== 1) conflict("STALE_CHARGE")

    const commission = await this.retrieveCommissionOrThrow(
      charge.commission_id,
      context
    )
    await this.appendEvent_(
      {
        commission_id: charge.commission_id,
        rule: "payment:hold_cleared",
        fromStatus: commission.status,
        toStatus: commission.status,
        actor: input.actor,
        aggregateVersion: commission.aggregate_version,
        proofRevision: commission.proof_revision,
        // A staff accountability note is internal: the customer timeline shows
        // `public_message`, which this action deliberately leaves empty.
        message: null,
        privateNote: input.note ?? null,
      },
      context
    )

    return await this.retrieveChargeOrThrow(charge.id, context)
  }

  /**
   * Finance/admin mismatch resolution (D5, H6). Requires the caller to be a
   * finance/admin user — a system path can never resolve a mismatch — and
   * moves `mismatch → mismatch_resolved` with `mismatch_resolved_at` and an
   * audit event, in one transaction. The active-charge unique index excludes
   * `mismatch_resolved`, so only after this may a corrected charge exist.
   */
  @InjectManager()
  async resolveChargeMismatch(
    input: { charge_id: string; note?: string | null; actor: CommissionActor },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionChargeRow> {
    return await this.resolveChargeMismatch_(input, context)
  }

  @InjectTransactionManager()
  protected async resolveChargeMismatch_(
    input: { charge_id: string; note?: string | null; actor: CommissionActor },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionChargeRow> {
    assertFinanceActor(input.actor)

    const charge = await this.retrieveChargeOrThrow(input.charge_id, context)
    if (charge.status !== "mismatch") conflict("NOT_MISMATCH")

    const manager = context.transactionManager as EntityManager
    // @transition: status CAS
    const affected: number = await manager.nativeUpdate(
      "commission_charge",
      { id: charge.id, status: "mismatch" },
      {
        status: "mismatch_resolved",
        mismatch_resolved_at: new Date(),
        updated_at: new Date(),
      }
    )
    // Zero rows is either a concurrent resolution (already `mismatch_resolved`)
    // or a status change — both answer NOT_MISMATCH.
    if (affected !== 1) conflict("NOT_MISMATCH")

    const commission = await this.retrieveCommissionOrThrow(
      charge.commission_id,
      context
    )
    await this.appendEvent_(
      {
        commission_id: charge.commission_id,
        rule: "payment:mismatch_resolved",
        fromStatus: commission.status,
        toStatus: commission.status,
        actor: input.actor,
        aggregateVersion: commission.aggregate_version,
        proofRevision: commission.proof_revision,
        // A staff accountability note is internal: the customer timeline shows
        // `public_message`, which this action deliberately leaves empty.
        message: null,
        privateNote: input.note ?? null,
      },
      context
    )

    return await this.retrieveChargeOrThrow(charge.id, context)
  }

  /* --------------------------------------------------------------------- *
   * Assets
   * --------------------------------------------------------------------- */

  @InjectManager()
  async createUploadIntent(
    input: {
      commission_id: string
      role: CommissionAssetRole
      display_filename: string
      content_type: string
      claimed_byte_size: number
      staging_key: string
      quarantine_key: string
      public_asset_id: string
      intent_expires_at: Date
      consent_version?: string | null
      consent_at?: Date | null
      marketing_consent_version?: string | null
      marketing_consent_at?: Date | null
      retention_deadline?: Date | null
      /** Meter this intent against the owner's daily budget (§8.7.3 I). */
      enforce_quota?: { now: Date }
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    return await this.createUploadIntent_(input, context)
  }

  @InjectTransactionManager()
  protected async createUploadIntent_(
    input: {
      commission_id: string
      role: CommissionAssetRole
      display_filename: string
      content_type: string
      claimed_byte_size: number
      staging_key: string
      quarantine_key: string
      public_asset_id: string
      intent_expires_at: Date
      consent_version?: string | null
      consent_at?: Date | null
      marketing_consent_version?: string | null
      marketing_consent_at?: Date | null
      retention_deadline?: Date | null
      enforce_quota?: { now: Date }
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    if (input.enforce_quota) {
      // §8.7.3 I. The workflow checks the budget early and cheaply; this is the
      // check that holds. The advisory lock is transaction-scoped, so two intents
      // racing for the last bytes serialise here and the loser re-reads the usage
      // the winner just committed. Without it both read the same usage and both
      // pass — a 500 MiB day became 500 MiB × concurrency.
      const manager = context.transactionManager as EntityManager
      const owner = (
        await this.retrieveCommissionOrThrow(input.commission_id, context)
      ).owner_customer_id
      // `manager.execute` keeps the advisory lock inside this transaction — see
      // the note in `lockChargePrecondition_`; `getConnection().execute` would
      // run it on a pooled connection and release the lock at statement end.
      await manager.execute("select pg_advisory_xact_lock(hashtextextended(?, 0))", [owner])
      const usage = await this.ownerUploadUsage(
        { owner_customer_id: owner, since: quotaWindowStart(input.enforce_quota.now) },
        context
      )
      const quota = decideUploadQuota({
        usage,
        requested_bytes: input.claimed_byte_size,
        now: input.enforce_quota.now,
      })
      if (!quota.allowed) throw quotaExceeded(quota)
    }

    const [created] = await this.commissionAssetRepository_.create(
      [
        {
          ...input,
          state: "intent",
          virus_scan_state: "pending",
          finalize_attempt_count: 0,
          sign_count: 0,
        },
      ],
      context
    )
    return created
  }

  /**
   * Finalize claim (§8.7.3 B). The CAS moves `intent → uploaded` exactly once,
   * bound to the intent's own expiry: a replayed or late finalize answers
   * `STALE_INTENT` and the quarantine hand-off never runs twice.
   */
  @InjectManager()
  async claimAssetFinalize(
    input: { asset_id: string; commission_id: string; claimed_byte_size: number },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    return await this.claimAssetFinalize_(input, context)
  }

  @InjectTransactionManager()
  protected async claimAssetFinalize_(
    input: { asset_id: string; commission_id: string; claimed_byte_size: number },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    const asset = await this.retrieveAssetOrThrow(input.asset_id, context)
    if (asset.commission_id !== input.commission_id) conflict("ASSET_NOT_OWNED")
    if (asset.state !== "intent") conflict("STALE_INTENT")
    if (asset.intent_expires_at && asset.intent_expires_at.getTime() < Date.now()) {
      conflict("INTENT_EXPIRED")
    }
    if (asset.claimed_byte_size !== input.claimed_byte_size) {
      conflict("BYTE_SIZE_MISMATCH")
    }

    const manager = context.transactionManager as EntityManager
    const affected: number = await manager.nativeUpdate(
      "commission_asset",
      { id: asset.id, state: "intent" },
      {
        state: "uploaded",
        finalized_at: new Date(),
        finalize_attempt_count: asset.finalize_attempt_count + 1,
        updated_at: new Date(),
      }
    )
    if (affected !== 1) conflict("STALE_INTENT")

    return await this.retrieveAssetOrThrow(asset.id, context)
  }

  /**
   * Finalize hand-off: `uploaded → processing`, once the quarantined copy exists
   * and the job is on the queue.
   *
   * `byte_size`/`sha256` are the values Medusa measured from the stored bytes.
   * `client_sha256_claim` is kept beside them, never substituted for them: the
   * worker re-verifies the same digest before it normalizes anything.
   */
  @InjectManager()
  async markAssetQueued(
    input: {
      asset_id: string
      commission_id: string
      byte_size: number
      sha256: string
      client_sha256_claim?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    return await this.markAssetQueued_(input, context)
  }

  @InjectTransactionManager()
  protected async markAssetQueued_(
    input: {
      asset_id: string
      commission_id: string
      byte_size: number
      sha256: string
      client_sha256_claim?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    const asset = await this.retrieveAssetOrThrow(input.asset_id, context)
    if (asset.commission_id !== input.commission_id) conflict("ASSET_NOT_OWNED")

    const manager = context.transactionManager as EntityManager
    const affected: number = await manager.nativeUpdate(
      "commission_asset",
      { id: asset.id, state: "uploaded", commission_id: asset.commission_id },
      {
        state: "processing",
        byte_size: input.byte_size,
        sha256: input.sha256,
        client_sha256_claim: input.client_sha256_claim ?? null,
        updated_at: new Date(),
      }
    )
    if (affected !== 1) conflict("STALE_ASSET")

    return await this.retrieveAssetOrThrow(asset.id, context)
  }

  /** Worker result sink: measured truth replaces the browser's claims. */
  @InjectManager()
  async applyWorkerResult(
    input: {
      asset_id: string
      outcome: "clean" | "rejected" | "error"
      reason_code?: string | null
      byte_size?: number | null
      sha256?: string | null
      object_key?: string | null
      preview_key?: string | null
      scanner_version?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    return await this.applyWorkerResult_(input, context)
  }

  @InjectTransactionManager()
  protected async applyWorkerResult_(
    input: {
      asset_id: string
      outcome: "clean" | "rejected" | "error"
      reason_code?: string | null
      byte_size?: number | null
      sha256?: string | null
      object_key?: string | null
      preview_key?: string | null
      scanner_version?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    const asset = await this.retrieveAssetOrThrow(input.asset_id, context)
    if (asset.state === "deleted") conflict("ASSET_DELETED")

    // One writer, and only from `processing`. A result for an asset that already
    // reached a decision is a replay (same evidence) or a contradiction; writing
    // it again would let a second, different verdict overwrite the first. The
    // write itself is a CAS on `state` (below), so two results that both read
    // `processing` cannot both commit.
    if (asset.state === "available" || asset.state === "rejected") {
      const sameOutcome =
        (asset.state === "available" && input.outcome === "clean") ||
        (asset.state === "rejected" && input.outcome !== "clean")
      const sameEvidence = !input.sha256 || !asset.sha256 || input.sha256 === asset.sha256
      if (sameOutcome && sameEvidence) return asset
      conflict("WORKER_RESULT_CONFLICT")
    }
    if (asset.state !== "processing") conflict("WORKER_RESULT_STALE")

    const commission = await this.retrieveCommissionOrThrow(asset.commission_id, context)
    const audit = async (rule: string, note: string, context: Context<EntityManager>) =>
      await this.appendEvent_(
        {
          commission_id: commission.id,
          rule,
          fromStatus: null,
          toStatus: null,
          actor: MEDIA_WORKER_ACTOR,
          aggregateVersion: commission.aggregate_version,
          proofRevision: commission.proof_revision,
          message: null,
          privateNote: note,
        },
        context
      )

    if (input.outcome === "clean") {
      if (!input.sha256 || !input.byte_size || !input.object_key) {
        conflict("WORKER_RESULT_INCOMPLETE")
      }
      // The measured digest replaces the browser's claim; a worker that scanned
      // different bytes cannot settle this asset.
      if (asset.sha256 && asset.sha256 !== input.sha256) {
        conflict("WORKER_RESULT_HASH_MISMATCH")
      }
      const manager = context.transactionManager as EntityManager
      // The CAS, not the pre-read, is what makes this one writer: two results can
      // both read `processing`, and only the one whose `state` predicate still
      // matches commits. The read above decides *how* to answer a duplicate
      // (replay returns silently, a contradiction is refused); it cannot decide
      // whether to write.
      const affected: number = await manager.nativeUpdate(
        "commission_asset",
        { id: asset.id, state: "processing" },
        {
          state: "available",
          object_key: input.object_key,
          byte_size: input.byte_size,
          sha256: input.sha256,
          // The derivative is private until a publish gate says otherwise
          // (§9.6 item 2355, D-39). `public_derivative_key` stays null: it
          // is publication state, not "a preview exists".
          preview_key: input.preview_key ?? null,
          virus_scan_state: "clean",
          virus_scanner_version: input.scanner_version ?? null,
          virus_scan_completed_at: new Date(),
          updated_at: new Date(),
        }
      )
      if (affected !== 1) conflict("WORKER_RESULT_STALE")
      const updated = await this.retrieveAssetOrThrow(asset.id, context)
      await audit(
        "asset_scan_clean",
        `worker: ${asset.role} asset ${asset.public_asset_id} scanned clean (${input.byte_size} bytes)`,
        context
      )
      return updated
    }

    const manager = context.transactionManager as EntityManager
    const affected: number = await manager.nativeUpdate(
      "commission_asset",
      { id: asset.id, state: "processing" },
      {
        state: "rejected",
        virus_scan_state: input.outcome === "rejected" ? "infected" : "error",
        virus_scanner_version: input.scanner_version ?? null,
        virus_scan_completed_at: new Date(),
        updated_at: new Date(),
      }
    )
    if (affected !== 1) conflict("WORKER_RESULT_STALE")
    const updated = await this.retrieveAssetOrThrow(asset.id, context)
    await audit(
      "asset_scan_rejected",
      `worker: ${asset.role} asset ${asset.public_asset_id} rejected (${input.reason_code ?? input.outcome})`,
      context
    )
    return updated
  }

  /* --------------------------------------------------------------------- *
   * Marketing publication (§9.6 item 2355, D-39)
   * --------------------------------------------------------------------- */

  /**
   * Publish one asset's derivative for the public gallery.
   *
   * The gate is the asset's **own** recorded marketing consent, a version this
   * checkout still supports, `available` state and a non-null `preview_key`.
   * `preview_key` and `public_derivative_key` end up equal because the
   * published object *is* the preview — no copy is made.
   *
   * Idempotent: a second publish of the same asset answers the row and writes
   * no second event. That matters for a staff retry after a timeout, where a
   * duplicate event would read as two publications in the audit trail.
   */
  @InjectManager()
  async publishAssetForMarketing(
    input: {
      asset_id: string
      commission_id?: string | null
      display_name?: string | null
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    return await this.publishAssetForMarketing_(input, context)
  }

  @InjectTransactionManager()
  protected async publishAssetForMarketing_(
    input: {
      asset_id: string
      commission_id?: string | null
      display_name?: string | null
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    this.assertMarketingPublisher_(input.actor)

    const asset = await this.retrieveAssetOrThrow(input.asset_id, context)
    // A foreign asset answers exactly like a missing one.
    if (input.commission_id && asset.commission_id !== input.commission_id) {
      notFound("ASSET_NOT_FOUND")
    }

    const decision = decideMarketingPublication({
      asset,
      display_name: input.display_name,
      isSupportedConsentVersion: isSupportedMarketingConsentVersion,
    })
    if (decision.kind === "refuse") {
      if (decision.code === "INVALID_DISPLAY_NAME") {
        throw new MedusaError(MedusaError.Types.INVALID_DATA, decision.code)
      }
      conflict(decision.code)
    }
    if (decision.kind === "already_published") return asset

    const commission = await this.retrieveCommissionOrThrow(asset.commission_id, context)
    const manager = context.transactionManager as EntityManager
    const publishedAt = new Date()
    const affected: number = await manager.nativeUpdate(
      "commission_asset",
      /*
       * Flat where, no nested operators. Every column the gate read is
       * re-asserted, because the read and the write are not one transaction:
       *
       * - `state` — the asset may have left `available` (rejected, deleted by a
       *   request, expired) between the two;
       * - `preview_key` — the derivative the decision was made about;
       * - `marketing_consent_version` — the customer may have withdrawn consent
       *   in that window, and a withdrawal on a never-published asset clears the
       *   consent but keeps the preview, so without this term the publish would
       *   win and leave a published row that no longer consents (the exact race
       *   the gate exists to prevent);
       * - `public_derivative_key: null` — two concurrent publishes must not both
       *   match. The loser sees `affected = 0`, re-reads, finds the winner's key
       *   and returns it without appending a second event.
       */
      {
        id: asset.id,
        state: "available",
        preview_key: decision.preview_key,
        marketing_consent_version: decision.consent_version,
        public_derivative_key: null,
      },
      {
        public_derivative_key: decision.preview_key,
        marketing_published_at: publishedAt,
        marketing_display_name: decision.display_name,
        updated_at: publishedAt,
      }
    )

    if (affected !== 1) {
      const reread = await this.freshAsset_(asset.id, context)
      // A concurrent publish that won the race is still a success; this caller
      // must not append the event a second time.
      if (reread.public_derivative_key && reread.marketing_published_at) return reread
      conflict("ASSET_NOT_AVAILABLE")
    }

    const updated = await this.freshAsset_(asset.id, context)

    await this.appendEvent_(
      {
        commission_id: commission.id,
        rule: "asset_marketing_published",
        fromStatus: null,
        toStatus: null,
        actor: input.actor,
        aggregateVersion: commission.aggregate_version,
        proofRevision: commission.proof_revision,
        message: null,
        // The note names the opaque id only — never an object key (§8.7.3 J).
        privateNote: `marketing: asset ${asset.public_asset_id} published`,
      },
      context
    )

    return updated
  }

  /**
   * Take one asset out of the gallery, by staff.
   *
   * This is an **editorial** takedown, not a revocation of permission, and the
   * two are deliberately different (D-39):
   *
   * - unpublishing clears `public_derivative_key`, `marketing_published_at` and
   *   the display name, and keeps the private preview and the recorded consent,
   *   so the studio can publish the same consented asset again without asking
   *   the worker to re-derive anything;
   * - a **customer withdrawal** of promotional consent purges the derivative and
   *   clears the consent (see `withdrawMarketingConsentForCustomer`) — after
   *   that, republishing is impossible until the customer agrees again, which is
   *   the point of withdrawing.
   *
   * Purging here would leave a permanently unpublishable asset behind a single
   * mis-click: nothing in the pipeline can mint a preview for an `available` row
   * (finalize refuses it and a worker result only writes from `processing`).
   */
  @InjectManager()
  async withdrawAssetMarketingWithStaff(
    input: {
      asset_id: string
      commission_id?: string | null
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    return await this.withdrawAssetMarketingWithStaff_(input, context)
  }

  @InjectTransactionManager()
  protected async withdrawAssetMarketingWithStaff_(
    input: {
      asset_id: string
      commission_id?: string | null
      actor: CommissionActor
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    this.assertMarketingPublisher_(input.actor)

    const asset = await this.retrieveAssetOrThrow(input.asset_id, context)
    if (input.commission_id && asset.commission_id !== input.commission_id) {
      notFound("ASSET_NOT_FOUND")
    }

    // Already private: success, and no second event.
    if (asset.public_derivative_key === null && asset.marketing_published_at === null) {
      return asset
    }

    return await this.clearPublication_(asset, {
      actor: input.actor,
      context,
    })
  }

  /**
   * The owning customer's withdrawal (§11 D-39 decision 8).
   *
   * It clears the recorded promotional permission **and** un-publishes, in that
   * order: the object is purged first, then the row loses both the permission
   * and the publication. A second call is a no-op with no event — a customer
   * pressing the control twice must not write two audit rows.
   */
  @InjectManager()
  async withdrawMarketingConsentForCustomer(
    input: {
      asset_id: string
      commission_id?: string | null
      actor: CommissionActor
      purgeObject: (key: string) => Promise<number>
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    return await this.withdrawMarketingConsentForCustomer_(input, context)
  }

  @InjectTransactionManager()
  protected async withdrawMarketingConsentForCustomer_(
    input: {
      asset_id: string
      commission_id?: string | null
      actor: CommissionActor
      purgeObject: (key: string) => Promise<number>
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    if (input.actor.kind !== "customer" || !input.actor.id) forbidden("FORBIDDEN_ROLE")

    const asset = await this.retrieveAssetOrThrow(input.asset_id, context)
    if (input.commission_id && asset.commission_id !== input.commission_id) {
      notFound("ASSET_NOT_FOUND")
    }

    const commission = await this.retrieveCommissionOrThrow(asset.commission_id, context)
    if (commission.owner_customer_id !== input.actor.id) notFound("ASSET_NOT_FOUND")

    const nothingToWithdraw =
      asset.marketing_consent_version === null &&
      asset.public_derivative_key === null &&
      asset.marketing_published_at === null
    if (nothingToWithdraw) return asset

    // Only a *published* object is erased here. Withdrawing permission is not
    // deleting the photograph: an asset that was never published keeps its
    // private preview for the ordinary retention window. When it was published,
    // the published bytes are the preview (D-39), so both pointers go with the
    // object — see `withdrawAssetMarketingWithStaff_`.
    const publishedKey = asset.public_derivative_key ?? asset.preview_key
    const hadPublishedObject = asset.public_derivative_key !== null
    if (hadPublishedObject && publishedKey) {
      await input.purgeObject(publishedKey)
    }

    const manager = context.transactionManager as EntityManager
    const withdrawal = {
      marketing_consent_version: null,
      marketing_consent_at: null,
      public_derivative_key: null,
      marketing_published_at: null,
      marketing_display_name: null,
      updated_at: new Date(),
      // The published bytes are the preview (D-39), so a purge takes the
      // pointer with it; an unpublished asset keeps its private preview.
      ...(hadPublishedObject ? { preview_key: null } : {}),
    }
    const affected: number = await manager.nativeUpdate(
      "commission_asset",
      { id: asset.id },
      withdrawal
    )
    if (affected !== 1) conflict("STALE_ASSET")

    // `nativeUpdate` bypasses the identity map, so the row is re-read with
    // `refresh`: a stale managed entity would answer the route with a
    // publication the database no longer has.
    const updated = await this.freshAsset_(asset.id, context)

    await this.appendEvent_(
      {
        commission_id: commission.id,
        rule: "asset_marketing_withdrawn",
        fromStatus: null,
        toStatus: null,
        actor: input.actor,
        aggregateVersion: commission.aggregate_version,
        proofRevision: commission.proof_revision,
        message: null,
        privateNote: `marketing: asset ${asset.public_asset_id} withdrawn by owner`,
      },
      context
    )

    return updated
  }

  /**
   * The public gallery read: only rows that are published *and* still
   * available, newest first, hard-capped. Consent-withdrawn, tombstoned and
   * consented-but-unpublished rows have no `marketing_published_at`, so the
   * query excludes them without a second condition.
   */
  @InjectManager()
  async listPublishedMarketingAssets(
    limit: number = PUBLIC_GALLERY_LIMIT,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow[]> {
    const take = Math.min(Math.max(Math.trunc(limit) || PUBLIC_GALLERY_LIMIT, 1), PUBLIC_GALLERY_LIMIT)
    const rows: CommissionAssetRow[] = await this.commissionAssetRepository_.find(
      {
        where: { state: "available", marketing_published_at: { $ne: null } },
        orderBy: { marketing_published_at: "DESC" },
        take,
      },
      context
    )
    return rows.filter(isPubliclyPublished)
  }

  /**
   * Resolve a gallery id to a published row. Unknown, unpublished, withdrawn
   * and tombstoned all raise the one coded `ASSET_NOT_FOUND`, so the route
   * cannot be used to tell them apart (§8.7.3 C).
   */
  @InjectManager()
  async retrievePublishedMarketingAssetByPublicId(
    publicAssetId: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    const [row] = await this.commissionAssetRepository_.find(
      { where: { public_asset_id: publicAssetId } },
      context
    )
    if (!row || !isPubliclyPublished(row)) notFound("ASSET_NOT_FOUND")
    return row
  }

  /**
   * A row read with `refresh`, for after a `nativeUpdate`.
   *
   * MikroORM's `nativeUpdate` writes SQL directly and does not refresh the
   * managed entity, so a plain re-read can hand back the pre-update object —
   * which is how a withdrawal answered with a key the database had cleared.
   */
  private async freshAsset_(
    id: string,
    context: Context<EntityManager>
  ): Promise<CommissionAssetRow> {
    const [row] = await this.commissionAssetRepository_.find(
      { where: { id }, options: { refresh: true } },
      context
    )
    if (!row) notFound("ASSET_NOT_FOUND")
    return row
  }

  private assertMarketingPublisher_(actor: CommissionActor): void {
    if (actor.kind !== "user" || !actor.id) forbidden("FORBIDDEN_ROLE")
    if (!MARKETING_PUBLISH_ROLES.some((role) => actor.roles.includes(role))) {
      forbidden("FORBIDDEN_ROLE")
    }
  }

  /**
   * Clear the publication only: the private preview and the consent stay, so an
   * editorial takedown is reversible (D-39). Called by the staff withdrawal.
   */
  private async clearPublication_(
    asset: CommissionAssetRow,
    input: { actor: CommissionActor; context: Context<EntityManager> }
  ): Promise<CommissionAssetRow> {
    const commission = await this.retrieveCommissionOrThrow(asset.commission_id, input.context)
    const manager = input.context.transactionManager as EntityManager
    const affected: number = await manager.nativeUpdate(
      "commission_asset",
      { id: asset.id },
      {
        public_derivative_key: null,
        marketing_published_at: null,
        marketing_display_name: null,
        updated_at: new Date(),
      }
    )
    if (affected !== 1) conflict("STALE_ASSET")

    const updated = await this.freshAsset_(asset.id, input.context)

    await this.appendEvent_(
      {
        commission_id: commission.id,
        rule: "asset_marketing_withdrawn",
        fromStatus: null,
        toStatus: null,
        actor: input.actor,
        aggregateVersion: commission.aggregate_version,
        proofRevision: commission.proof_revision,
        message: null,
        privateNote: `marketing: asset ${asset.public_asset_id} withdrawn`,
      },
      input.context
    )

    return updated
  }

  /** Idempotent tombstone used by the retention job. */
  @InjectManager()
  async tombstoneAsset(
    input: { asset_id: string },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    return await this.tombstoneAsset_(input, context)
  }

  @InjectTransactionManager()
  protected async tombstoneAsset_(
    input: { asset_id: string },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    const asset = await this.retrieveAssetOrThrow(input.asset_id, context)
    if (asset.state === "deleted") return asset
    const [updated] = await this.commissionAssetRepository_.update(
      [
        {
          entity: asset,
          update: { state: "deleted", object_key: null, preview_key: null, public_derivative_key: null, marketing_published_at: null, marketing_display_name: null },
        },
      ],
      context
    )
    return updated
  }

  @InjectManager()
  async expireAssetsBefore(
    cutoff: Date,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow[]> {
    return await this.expireAssetsBefore_(cutoff, context)
  }

  @InjectTransactionManager()
  protected async expireAssetsBefore_(
    cutoff: Date,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow[]> {
    const expired: CommissionAssetRow[] =
      await this.commissionAssetRepository_.find(
        {
          where: {
            state: { $in: ["intent", "uploaded"] },
            intent_expires_at: { $lt: cutoff },
          },
          take: 200,
        },
        context
      )
    const updated: CommissionAssetRow[] = []
    for (const asset of expired) {
      const [row] = await this.commissionAssetRepository_.update(
        [{ entity: asset, update: { state: "expired" } }],
        context
      )
      updated.push(row)
    }
    return updated
  }

  /**
   * Commissions whose retention clock has run out (§9.6, D-35).
   *
   * Bounded read: the sweep takes a page at a time and stops when a page comes
   * back short, so it can never grow with the whole commission history. Only
   * terminal commissions carry a deadline at all — the column is null for
   * everything still in progress.
   */
  @InjectManager()
  async listCommissionsDueForRetention(
    cutoff: Date,
    take = 200,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionRow[]> {
    return await this.commissionRepository_.find(
      {
        where: {
          status: { $in: [...TERMINAL_COMMISSION_STATUSES] },
          retention_deadline: { $lte: cutoff },
        },
        take,
      },
      context
    )
  }

  /**
   * Tombstones one asset after its private objects are gone, and records it.
   *
   * This deliberately runs **after** the objects are removed, not before: a row
   * marked `deleted` whose bytes still sit in a bucket is unretryable, because
   * the sweep selects on state. A failed removal therefore leaves the row
   * intact and the next tick tries again, and removal itself is idempotent (a
   * missing object is a success). §9.6 item 2357 words this "tombstone-first";
   * the ordering is reversed here on purpose and the reason is recorded in the
   * plan rather than hidden in the code.
   */
  @InjectManager()
  async retireAssetForRetention(
    input: { asset_id: string },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    return await this.retireAssetForRetention_(input, context)
  }

  @InjectTransactionManager()
  protected async retireAssetForRetention_(
    input: { asset_id: string },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    const asset = await this.retrieveAssetOrThrow(input.asset_id, context)
    if (asset.state === "deleted") return asset

    const commission = await this.retrieveCommissionOrThrow(asset.commission_id, context)

    const [updated] = await this.commissionAssetRepository_.update(
      [
        {
          entity: asset,
          update: {
            state: "deleted",
            object_key: null,
            preview_key: null,
            public_derivative_key: null,
            marketing_published_at: null,
            marketing_display_name: null,
            staging_key: null,
            quarantine_key: null,
          },
        },
      ],
      context
    )

    // An audit row, not a transition: the status and both revisions are the
    // values just read, so the append-only trail stays non-decreasing while the
    // aggregate itself does not move.
    await this.appendEvent_(
      {
        commission_id: commission.id,
        rule: "asset_retention_deleted",
        fromStatus: null,
        toStatus: null,
        actor: RETENTION_ACTOR,
        aggregateVersion: commission.aggregate_version,
        proofRevision: commission.proof_revision,
        message: null,
        privateNote: `retention: ${asset.role} asset ${asset.public_asset_id} deleted`,
      },
      context
    )

    return updated
  }

  /**
   * Tombstones one asset because its owner asked for it — the customer's
   * "delete on request" (§9.6 item 2357, D-35).
   *
   * Same ordering as retention: the workflow removes the private objects first
   * and calls this only after they are gone, so a removal failure leaves the row
   * selectable and retryable instead of tombstoning over live bytes.
   *
   * Unlike retention, nothing here is conditional on the commission being
   * terminal and the promotional consent does not protect the asset: an explicit
   * request outranks the clock and the permission, so the consent columns are
   * cleared with the keys — the permission dies with the photograph. The event
   * keeps who asked and which opaque id went away; the commission, its charges
   * and its event trail are untouched.
   */
  @InjectManager()
  async retireAssetForCustomerRequest(
    input: { asset_id: string; actor: CommissionActor },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    return await this.retireAssetForCustomerRequest_(input, context)
  }

  @InjectTransactionManager()
  protected async retireAssetForCustomerRequest_(
    input: { asset_id: string; actor: CommissionActor },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionAssetRow> {
    const asset = await this.retrieveAssetOrThrow(input.asset_id, context)
    if (asset.state === "deleted") return asset

    const commission = await this.retrieveCommissionOrThrow(asset.commission_id, context)

    const [updated] = await this.commissionAssetRepository_.update(
      [
        {
          entity: asset,
          update: {
            state: "deleted",
            object_key: null,
            preview_key: null,
            public_derivative_key: null,
            marketing_published_at: null,
            marketing_display_name: null,
            staging_key: null,
            quarantine_key: null,
            marketing_consent_version: null,
            marketing_consent_at: null,
          },
        },
      ],
      context
    )

    await this.appendEvent_(
      {
        commission_id: commission.id,
        rule: "asset_deleted_on_request",
        fromStatus: null,
        toStatus: null,
        actor: input.actor,
        aggregateVersion: commission.aggregate_version,
        proofRevision: commission.proof_revision,
        message: null,
        privateNote: `request: ${asset.role} asset ${asset.public_asset_id} deleted by owner`,
      },
      context
    )

    return updated
  }

  /* --------------------------------------------------------------------- *
   * Draft cleanup
   * --------------------------------------------------------------------- */

  /**
   * Removes a brief that never reached a financial state — the compensating
   * action of `create-commission`. It refuses once a charge exists: from that
   * point the row and its event trail are the accounting record and a
   * cancellation is a guarded transition, not a delete.
   */
  @InjectManager()
  async purgeCommissionDraft(
    id: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<void> {
    await this.purgeCommissionDraft_(id, context)
  }

  @InjectTransactionManager()
  protected async purgeCommissionDraft_(
    id: string,
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<void> {
    const charges = await this.listChargesFor(id, context)
    if (charges.length > 0) conflict("COMMISSION_HAS_CHARGES")
    const assets = await this.listAssets(id, context)
    for (const asset of assets) {
      await this.commissionAssetRepository_.delete({ id: asset.id }, context)
    }
    await this.commissionEventRepository_.delete({ commission_id: id }, context)
    await this.commissionRepository_.delete({ id }, context)
  }

  /* --------------------------------------------------------------------- *
   * Event log
   * --------------------------------------------------------------------- */

  @InjectManager()
  async appendEvent(
    input: {
      commission_id: string
      rule: string
      fromStatus: CommissionStatus | null
      toStatus: CommissionStatus | null
      actor: CommissionActor
      aggregateVersion: number
      proofRevision: number
      message?: string | null
      /** Staff-only note; never part of the customer DTO. */
      privateNote?: string | null
      paymentEventKey?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionEventRow> {
    return await this.appendEvent_(input, context)
  }

  @InjectTransactionManager()
  protected async appendEvent_(
    input: {
      commission_id: string
      rule: string
      fromStatus: CommissionStatus | null
      toStatus: CommissionStatus | null
      actor: CommissionActor
      aggregateVersion: number
      proofRevision: number
      message?: string | null
      /** Staff-only note; never part of the customer DTO. */
      privateNote?: string | null
      paymentEventKey?: string | null
    },
    @MedusaContext() context: Context<EntityManager> = {}
  ): Promise<CommissionEventRow> {
    const [event] = await this.commissionEventRepository_.create(
      [
        {
          commission_id: input.commission_id,
          event_type: input.rule,
          from_status: input.fromStatus,
          to_status: input.toStatus,
          actor_type: input.actor.kind,
          actor_id: input.actor.id,
          payment_event_key: input.paymentEventKey ?? null,
          public_message: input.message ?? null,
          private_note: input.privateNote ?? null,
          aggregate_version: input.aggregateVersion,
          proof_revision: input.proofRevision,
        },
      ],
      context
    )
    return event
  }
}

export { STAFF_ROLES, COMMISSION_TRANSITIONS }
export default CommissionsModuleService
