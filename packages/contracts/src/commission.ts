import { z } from "zod"

/**
 * Shared commission contracts.
 *
 * One definition used by the Medusa module/workflows, the Next.js storefront and
 * the private media worker. Everything here is pure: no `server-only`, no
 * `process.env`, no filesystem or clock reads, so the same module can be
 * imported by a Server Component, a workflow, a CLI and `node --test`.
 */

export const COMMISSION_STATUSES = [
  "brief_received",
  "review",
  "quote_sent",
  "deposit_pending",
  "sculpting",
  "proof_sent",
  "changes_requested",
  "approved",
  "printing",
  "finishing",
  "balance_pending",
  "shipped",
  "cancelled",
] as const

export type CommissionStatus = (typeof COMMISSION_STATUSES)[number]

export const CommissionStatusSchema = z.enum(COMMISSION_STATUSES)

/** `shipped` and `cancelled` end the lifecycle; nothing transitions out of them. */
export const COMMISSION_TERMINAL_STATUSES = ["shipped", "cancelled"] as const

/**
 * The production state machine (§9.6). This table is the single source of
 * truth: the Medusa service CAS validates against it and the Admin board renders
 * only the edges listed here. Actor/role/precondition guards live in the
 * service's `GUARDS` table, which must cover exactly these edges.
 */
export const COMMISSION_TRANSITIONS: Record<
  CommissionStatus,
  readonly CommissionStatus[]
> = {
  brief_received: ["review", "cancelled"],
  review: ["quote_sent", "cancelled"],
  quote_sent: ["deposit_pending", "review", "cancelled"],
  deposit_pending: ["sculpting", "cancelled"],
  sculpting: ["proof_sent", "cancelled"],
  proof_sent: ["changes_requested", "approved", "cancelled"],
  changes_requested: ["sculpting", "cancelled"],
  approved: ["printing", "cancelled"],
  printing: ["finishing", "cancelled"],
  finishing: ["balance_pending", "shipped", "cancelled"],
  balance_pending: ["shipped", "cancelled"],
  shipped: [],
  cancelled: [],
}

/** Every legal edge as `from>to`, in checklist order. */
export const COMMISSION_TRANSITION_EDGES = (
  Object.keys(COMMISSION_TRANSITIONS) as CommissionStatus[]
).flatMap((from) =>
  COMMISSION_TRANSITIONS[from].map((to) => `${from}>${to}` as const)
)

export type CommissionTransitionEdge =
  (typeof COMMISSION_TRANSITION_EDGES)[number]

export function isCommissionTransitionAllowed(
  from: string,
  to: string
): to is CommissionStatus {
  return (
    COMMISSION_STATUSES.includes(from as CommissionStatus) &&
    COMMISSION_STATUSES.includes(to as CommissionStatus) &&
    COMMISSION_TRANSITIONS[from as CommissionStatus].includes(
      to as CommissionStatus
    )
  )
}

export const CommissionStatusTransitionSchema = z
  .object({
    from: CommissionStatusSchema,
    to: CommissionStatusSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!isCommissionTransitionAllowed(value.from, value.to)) {
      ctx.addIssue({
        code: "custom",
        path: ["to"],
        message: `illegal transition ${value.from}>${value.to}`,
      })
    }
  })

export const COMMISSION_ASSET_ROLES = ["source_photo", "proof", "final"] as const
export const CommissionAssetRoleSchema = z.enum(COMMISSION_ASSET_ROLES)
export type CommissionAssetRole = z.infer<typeof CommissionAssetRoleSchema>

export const COMMISSION_ASSET_STATES = [
  "intent",
  "uploaded",
  "quarantined",
  "processing",
  "available",
  "rejected",
  "deleted",
  "expired",
] as const
export const CommissionAssetStateSchema = z.enum(COMMISSION_ASSET_STATES)
export type CommissionAssetState = z.infer<typeof CommissionAssetStateSchema>

export const COMMISSION_CHARGE_STATUSES = [
  "requires_payment",
  "processing",
  "authorized",
  "captured",
  "partially_refunded",
  "refunded",
  "canceled",
  "expired",
  "mismatch",
  "mismatch_resolved",
] as const
export const CommissionChargeStatusSchema = z.enum(
  COMMISSION_CHARGE_STATUSES
)
export type CommissionChargeStatus = (typeof COMMISSION_CHARGE_STATUSES)[number]

/** Charge states that no longer block a replacement charge (§8.7.3 H6). */
export const COMMISSION_CHARGE_INACTIVE_STATUSES = [
  "canceled",
  "expired",
  "mismatch_resolved",
] as const

export const COMMISSION_CHARGE_PURPOSES = ["deposit", "balance"] as const
export const CommissionChargePurposeSchema = z.enum(
  COMMISSION_CHARGE_PURPOSES
)
export type CommissionChargePurpose = z.infer<
  typeof CommissionChargePurposeSchema
>

/** Staff roles (§8.7.3 G12). `authenticate()` proves identity; these prove authority. */
export const STAFF_ROLES = ["ops", "artist", "finance", "admin"] as const
export const StaffRoleSchema = z.enum(STAFF_ROLES)
export type StaffRole = z.infer<typeof StaffRoleSchema>

/** Uploaded source photos are raster only; nothing else reaches the decoder. */
export const UPLOAD_CONTENT_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const
export const UploadContentTypeSchema = z.enum(UPLOAD_CONTENT_TYPES)

/** §9.6 technical launch limit: source photo ≤ 20 MiB. */
export const MAX_SOURCE_BYTE_SIZE = 20 * 1024 * 1024
/** §9.6 technical launch limit: decoded image ≤ 40 megapixels. */
export const MAX_SOURCE_MEGAPIXELS = 40
/** Upload intents are single-use and expire after 15 minutes (§8.7.3 A). */
export const UPLOAD_INTENT_TTL_SECONDS = 15 * 60

export const CreateCommissionInputSchema = z
  .object({
    subject_type: z.string().trim().min(1).max(40),
    style_key: z.string().trim().min(1).max(48),
    size_key: z.string().trim().min(1).max(48),
    finish_key: z.string().trim().min(1).max(48),
    plinth_key: z.string().trim().min(1).max(48).optional(),
    gift_note: z.string().trim().max(500).optional(),
    requested_deadline: z.string().datetime().optional(),
    source_photo_consent: z
      .object({
        accepted: z.literal(true),
        consent_version: z.string().trim().min(1).max(32),
      })
      .strict(),
  })
  .strict()

export const ApproveProofSchema = z
  .object({
    expected_aggregate_version: z.number().int().positive(),
    proof_revision: z.number().int().positive(),
  })
  .strict()

export const RequestProofChangesSchema = z
  .object({
    expected_aggregate_version: z.number().int().positive(),
    proof_revision: z.number().int().positive(),
    message: z.string().trim().min(1).max(1000),
  })
  .strict()

export const CommissionPriceSnapshotSchema = z
  .object({
    schema_version: z.literal(1),
    pricing_version: z.string().min(1).max(64),
    currency_code: z.string().regex(/^[a-z]{3}$/),
    total_minor: z.number().int().positive(),
    deposit_minor: z.number().int().nonnegative(),
    balance_minor: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.deposit_minor + value.balance_minor !== value.total_minor) {
      ctx.addIssue({
        code: "custom",
        path: ["balance_minor"],
        message: "deposit plus balance must equal total",
      })
    }
  })

export const CommissionChargeSnapshotSchema = z
  .object({
    schema_version: z.literal(1),
    commission_id: z.string().min(1).max(128),
    purpose: CommissionChargePurposeSchema,
    amount_minor: z.number().int().positive(),
    currency_code: z.string().regex(/^[a-z]{3}$/),
    pricing_version: z.string().min(1).max(64),
    commission_snapshot_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    commission_aggregate_version_at_creation: z.number().int().positive(),
  })
  .strict()

export const SetCommissionPriceSchema = z
  .object({
    expected_aggregate_version: z.number().int().positive(),
    snapshot: CommissionPriceSnapshotSchema,
  })
  .strict()

export const CreateCommissionUploadIntentSchema = z
  .object({
    role: CommissionAssetRoleSchema,
    content_type: UploadContentTypeSchema,
    display_filename: z.string().trim().min(1).max(180),
    claimed_byte_size: z.number().int().positive().max(MAX_SOURCE_BYTE_SIZE),
  })
  .strict()

export const FinalizeUploadInputSchema = z
  .object({
    claimed_byte_size: z.number().int().positive().max(MAX_SOURCE_BYTE_SIZE),
    client_sha256_claim: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict()

/** Internal-only: what Medusa hands the worker queue after a finalize claim. */
export const MediaJobInputSchema = z
  .object({
    schema_version: z.literal(1),
    asset_id: z.string().min(1).max(128),
    role: CommissionAssetRoleSchema,
    module: z.literal("commission"),
    owner_id: z.string().min(1).max(128),
    staging_key: z.string().min(1).max(512),
    quarantine_key: z.string().min(1).max(512),
    content_type: UploadContentTypeSchema,
    claimed_byte_size: z.number().int().positive().max(MAX_SOURCE_BYTE_SIZE),
    client_sha256_claim: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
  })
  .strict()

export const MediaJobResultSchema = z
  .object({
    schema_version: z.literal(1),
    asset_id: z.string().min(1).max(128),
    outcome: z.enum(["clean", "rejected", "error"]),
    reason_code: z.string().min(1).max(64).nullable(),
    retryable: z.boolean(),
    byte_size: z.number().int().nonnegative().nullable(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
    width: z.number().int().positive().nullable(),
    height: z.number().int().positive().nullable(),
    preview_byte_size: z.number().int().nonnegative().nullable(),
    scanner_version: z.string().max(64).nullable(),
  })
  .strict()

/** Read-only projections. Private object keys, hashes and claims never leak. */
export const CommissionAssetDtoSchema = z
  .object({
    id: z.string(),
    public_asset_id: z.string(),
    role: CommissionAssetRoleSchema,
    display_filename: z.string(),
    content_type: z.string(),
    state: CommissionAssetStateSchema,
    virus_scan_state: z.enum(["pending", "clean", "infected", "error"]),
    byte_size: z.number().int().nonnegative().nullable(),
    finalized_at: z.string().datetime().nullable(),
    created_at: z.string().datetime(),
  })
  .strict()

export const CommissionEventDtoSchema = z
  .object({
    id: z.string(),
    event_type: z.string(),
    from_status: CommissionStatusSchema.nullable(),
    to_status: CommissionStatusSchema.nullable(),
    actor_type: z.enum(["customer", "user", "system", "worker"]),
    public_message: z.string().nullable(),
    aggregate_version: z.number().int().positive(),
    proof_revision: z.number().int().nonnegative(),
    created_at: z.string().datetime(),
  })
  .strict()

export const CommissionChargeDtoSchema = z
  .object({
    id: z.string(),
    purpose: CommissionChargePurposeSchema,
    status: CommissionChargeStatusSchema,
    amount_minor: z.number().int().positive(),
    currency_code: z.string(),
    paid_at: z.string().datetime().nullable(),
  })
  .strict()

export const CommissionDtoSchema = z
  .object({
    id: z.string(),
    status: CommissionStatusSchema,
    subject_type: z.string(),
    style_key: z.string(),
    size_key: z.string(),
    finish_key: z.string(),
    plinth_key: z.string().nullable(),
    gift_note: z.string().nullable(),
    requested_deadline: z.string().datetime().nullable(),
    aggregate_version: z.number().int().positive(),
    proof_revision: z.number().int().nonnegative(),
    pricing: CommissionPriceSnapshotSchema.nullable(),
    assets: z.array(CommissionAssetDtoSchema),
    events: z.array(CommissionEventDtoSchema),
    charges: z.array(CommissionChargeDtoSchema),
    created_at: z.string().datetime(),
    updated_at: z.string().datetime(),
  })
  .strict()

export const UploadIntentDtoSchema = z
  .object({
    asset_id: z.string(),
    public_asset_id: z.string(),
    upload_url: z.string().url(),
    method: z.literal("PUT"),
    headers: z.record(z.string(), z.string()),
    expires_at: z.string().datetime(),
  })
  .strict()

export const CommissionUploadHeadersSchema = z
  .object({
    "content-type": z.string().min(1).max(128),
    "if-none-match": z.literal("*"),
    "x-amz-meta-intent": z.string().min(1).max(128),
  })
  .strict()

/** What the storefront receives for a single-use presigned PUT. */
export const CommissionUploadIntentSchema = z
  .object({
    asset_id: z.string().min(1).max(128),
    upload_url: z
      .string()
      .url()
      .refine((value) => value.startsWith("https://")),
    upload_token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    required_headers: CommissionUploadHeadersSchema,
    max_bytes: z.number().int().positive().max(MAX_SOURCE_BYTE_SIZE),
    expires_at: z.string().datetime(),
  })
  .strict()

/**
 * Deterministic canonical JSON: object keys sorted, `undefined` dropped, no
 * whitespace. A price snapshot must hash to the same digest on every host, so
 * this cannot rely on `JSON.stringify` key order.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value))
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new TypeError("canonicalJson: non-finite number")
    }
    return value
  }
  if (Array.isArray(value)) {
    return value.map((entry) => (entry === undefined ? null : canonicalize(entry)))
  }
  const source = value as Record<string, unknown>
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(source).sort()) {
    const entry = source[key]
    if (entry === undefined) continue
    result[key] = canonicalize(entry)
  }
  return result
}

export type CreateCommissionInput = z.infer<typeof CreateCommissionInputSchema>
export type ApproveProofInput = z.infer<typeof ApproveProofSchema>
export type RequestProofChangesInput = z.infer<
  typeof RequestProofChangesSchema
>
export type CommissionPriceSnapshot = z.infer<
  typeof CommissionPriceSnapshotSchema
>
export type CommissionChargeSnapshot = z.infer<
  typeof CommissionChargeSnapshotSchema
>
export type SetCommissionPriceInput = z.infer<
  typeof SetCommissionPriceSchema
>
export type CreateCommissionUploadIntentInput = z.infer<
  typeof CreateCommissionUploadIntentSchema
>
export type FinalizeUploadInput = z.infer<typeof FinalizeUploadInputSchema>
export type MediaJobInput = z.infer<typeof MediaJobInputSchema>
export type MediaJobResult = z.infer<typeof MediaJobResultSchema>
export type CommissionAssetDto = z.infer<typeof CommissionAssetDtoSchema>
export type CommissionEventDto = z.infer<typeof CommissionEventDtoSchema>
export type CommissionChargeDto = z.infer<typeof CommissionChargeDtoSchema>
export type CommissionDto = z.infer<typeof CommissionDtoSchema>
export type CommissionUploadIntent = z.infer<
  typeof CommissionUploadIntentSchema
>
export type UploadIntentDto = z.infer<typeof UploadIntentDtoSchema>
