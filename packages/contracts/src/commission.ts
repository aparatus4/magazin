import { z } from "zod"

import { ANONYMOUS_ANALYTICS_ID_PATTERN } from "./analytics"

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

/**
 * Which statuses accept an upload of each asset role (§9.6, §8.7.3 G2/G12).
 *
 * This is the rule the server enforces, so it lives beside the state machine
 * rather than in the workflow: the Admin board needs to know it too, and a board
 * that offers a control the API will refuse is how a correct refusal reads as a
 * broken button (measured 2026-12-13: "Upload proof" was offered in
 * `deposit_pending`, and the route answered `UPLOAD_NOT_ALLOWED_IN_DEPOSIT_PENDING`).
 *
 * A proof is only meaningful once the piece is being sculpted — that is what the
 * deposit buys — and a change request puts it back in the artist's hands.
 */
export const COMMISSION_ASSET_UPLOAD_STATUSES: Readonly<
  Record<CommissionAssetRole, readonly CommissionStatus[]>
> = Object.freeze({
  source_photo: [
    "brief_received",
    "review",
    "quote_sent",
    "deposit_pending",
    "sculpting",
    "changes_requested",
    "proof_sent",
  ],
  proof: ["sculpting", "changes_requested"],
  final: ["approved", "printing", "finishing", "balance_pending"],
})

/** True when `status` accepts an upload of `role` — the one check both sides use. */
export function isAssetUploadAllowedAt(
  role: CommissionAssetRole,
  status: CommissionStatus
): boolean {
  return COMMISSION_ASSET_UPLOAD_STATUSES[role].includes(status)
}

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
    /**
     * The browser's anonymous analytics id (D-42), present only when that
     * visitor consented to analytics. It rides the brief so the server-side
     * funnel events (deposit captured, proof approved, balance paid) join the
     * same visitor's browser events instead of splitting into a second funnel.
     *
     * It is an anonymous token, never an identity: it is not linked to the
     * customer, it is cleared when consent is withdrawn, and the commission page
     * and every DTO omit it.
     */
    analytics_id: z.string().regex(ANONYMOUS_ANALYTICS_ID_PATTERN).optional(),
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

/**
 * Internal-only: the queue message Medusa hands the private media worker after
 * a finalize claim (§8.7.3 B).
 *
 * This is the producer half of a two-sided contract. The worker validates the
 * same shape from its own package (`apps/private-media-worker/src/consumer.ts`)
 * because that image ships without the workspace packages; `schema_version`
 * here is carried by the queue name and the job payload, and both sides must
 * change together.
 *
 * `sha256` is the digest Medusa computed from the stored bytes during finalize,
 * never the browser's claim: the worker re-verifies the stream against it.
 */
export const MEDIA_QUEUE_JOB_NAME = "private-media.image"

export const MEDIA_QUEUE_KINDS = ["source_photo", "proof", "final"] as const
export const MediaQueueJobKindSchema = z.enum(MEDIA_QUEUE_KINDS)
export type MediaQueueJobKind = z.infer<typeof MediaQueueJobKindSchema>

/**
 * The presigned PUT the worker uses to upload the normalized WebP preview
 * (§9.6 item 2355, D-39).
 *
 * The worker holds no static storage credential: Medusa signs one key, one
 * content type and one short expiry at finalize, and the job carries it. The
 * URL is never persisted to a table and never logged.
 */
export const MediaPreviewPutSchema = z
  .object({
    key: z.string().min(1).max(512),
    url: z.string().url(),
    headers: z.record(z.string(), z.string()),
    expires_at: z.string().datetime(),
  })
  .strict()

export type MediaPreviewPut = z.infer<typeof MediaPreviewPutSchema>

export const MediaQueueJobSchema = z
  .object({
    job_id: z.string().uuid(),
    asset_id: z.string().regex(/^[A-Za-z0-9_]{1,128}$/),
    module: z.literal("commissions"),
    owner_id: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
    kind: MediaQueueJobKindSchema,
    object_key: z.string().min(1).max(512),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    byte_size: z.number().int().positive(),
    declared_content_type: UploadContentTypeSchema,
    preview_put: MediaPreviewPutSchema,
  })
  .strict()

export type MediaQueueJob = z.infer<typeof MediaQueueJobSchema>

/**
 * Private object keys are server-generated and never derived from a filename
 * (§8.7.3 A1): `v1/{module}/{owner}/{public_asset_id}/{nonce}.{ext}`.
 *
 * The owner segment accepts uppercase because Medusa's generated ids carry it;
 * the worker's own parser makes the same correction (D-27).
 */
export const PRIVATE_OBJECT_KEY_PATTERN =
  /^v1\/(quotes|commissions)\/([A-Za-z0-9_]+)\/([0-9a-f-]{36})\/([A-Za-z0-9_-]{22})\.(stl|obj|3mf|jpg|jpeg|png|webp)$/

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
    /**
     * The customer's own promotional permission (D-35/D-39): the version they
     * accepted, and when their photograph entered the public gallery. Both are
     * about the customer's rights, not the studio's internals, so the owner may
     * see them; no object key, preview key or owner id is projected.
     */
    marketing_consent_version: z.string().nullable(),
    marketing_published_at: z.string().datetime().nullable(),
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

/**
 * The list projection: one row per commission, with no assets, events or
 * charges.
 *
 * The account list must not fan out three child reads per row, and it has no
 * use for a customer's whole history on one screen. The detail route keeps
 * `CommissionDto` as the single full shape.
 */
export const CommissionSummaryDtoSchema = z
  .object({
    id: z.string(),
    status: CommissionStatusSchema,
    subject_type: z.string(),
    style_key: z.string(),
    size_key: z.string(),
    finish_key: z.string(),
    plinth_key: z.string().nullable(),
    requested_deadline: z.string().datetime().nullable(),
    aggregate_version: z.number().int().positive(),
    proof_revision: z.number().int().nonnegative(),
    pricing: CommissionPriceSnapshotSchema.nullable(),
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

/**
 * Where a presigned upload may point (§8.7.3 A: the token travels in the URL).
 *
 * HTTPS anywhere, plus plain HTTP on loopback only. The loopback exception is
 * what makes a local S3 (or a dev gateway) usable without a TLS certificate;
 * it cannot weaken a deployed host, because a production workflow refuses
 * anything but HTTPS before the URL is handed to a browser
 * (`UPLOAD_URL_INSECURE`).
 */
const LOOPBACK_HTTP_URL =
  /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?(?:[/?#]|$)/i

/**
 * Deliberately regex-based: `packages/contracts` is imported by the browser
 * bundle, so it must not depend on a `URL` global or on Node types.
 */
export function isAllowedUploadUrl(value: string): boolean {
  if (/^https:\/\/[^\s]+$/i.test(value)) return true
  return LOOPBACK_HTTP_URL.test(value)
}

/** What the storefront receives for a single-use presigned PUT. */
export const CommissionUploadIntentSchema = z
  .object({
    asset_id: z.string().min(1).max(128),
    upload_url: z
      .string()
      .url()
      .refine(isAllowedUploadUrl, "upload_url must be https, or http on loopback"),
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
export type CommissionAssetDto = z.infer<typeof CommissionAssetDtoSchema>
export type CommissionEventDto = z.infer<typeof CommissionEventDtoSchema>
export type CommissionChargeDto = z.infer<typeof CommissionChargeDtoSchema>
export type CommissionDto = z.infer<typeof CommissionDtoSchema>
export type CommissionSummaryDto = z.infer<typeof CommissionSummaryDtoSchema>
export type CommissionUploadIntent = z.infer<
  typeof CommissionUploadIntentSchema
>
export type UploadIntentDto = z.infer<typeof UploadIntentDtoSchema>

/* ------------------------------------------------------------------------- *
 * Worker → Medusa media result (§8.7.3 E9, §9.6)
 * ------------------------------------------------------------------------- */

/**
 * The worker emits one small, versioned document per job — never a path, a
 * bucket, an object key, a signed URL or image bytes.
 *
 * This is the consumer-side authority. The worker ships as its own image without
 * the workspace packages, so it validates the same shape from a local copy
 * (`apps/private-media-worker/src/result.ts`). The two halves are held together
 * by a shared fixture that both test suites must accept — a one-sided edit fails
 * a test instead of a live upload.
 *
 * The accepted object key is deliberately absent: Medusa already owns the
 * quarantine key and derives the accepted key from its own row, so a compromised
 * worker cannot point a delivery at another asset's object.
 */
export const MEDIA_RESULT_SCHEMA_VERSION = 1

/** Internal sink for the worker; the origin comes from configuration. */
export const MEDIA_RESULT_PATH = "/internal/custom/media/results"

/** Signed request shape shared by the worker's client and the Medusa route. */
export const MEDIA_RESULT_SIGNATURE_PREFIX = "forma-media-result.v1"
/** ±5 minutes of clock skew, after which a signed request is refused. */
export const MEDIA_RESULT_SIGNATURE_TOLERANCE_MS = 5 * 60 * 1000
/** The request is this small by construction; the route cap is slightly larger. */
export const MEDIA_RESULT_MAX_BYTES = 8 * 1024
export const MEDIA_RESULT_BODY_LIMIT = "16kb"

/** Header names the worker sets and the route reads. */
export const MEDIA_RESULT_HEADERS = Object.freeze({
  keyId: "x-forma-key-id",
  timestamp: "x-forma-timestamp",
  nonce: "x-forma-nonce",
  signature: "x-forma-signature",
})

/** Stable refusal codes; the worker treats all but `REPLAYED` as terminal. */
export const MEDIA_RESULT_CODES = [
  "RESULT_AUTH_MISSING",
  "RESULT_KEY_UNKNOWN",
  "RESULT_TIMESTAMP_INVALID",
  "RESULT_SIGNATURE_INVALID",
  "RESULT_REPLAYED",
  "INVALID_RESULT",
  "ASSET_NOT_FOUND",
  "ASSET_GONE",
  "WORKER_RESULT_STALE",
  "WORKER_RESULT_HASH_MISMATCH",
  "WORKER_RESULT_INCOMPLETE",
  "WORKER_RESULT_CONFLICT",
] as const

/**
 * Why a file did not become deliverable. The worker's own list; a new reason
 * must be added on both sides in the same change.
 */
export const MEDIA_REJECTION_REASONS = [
  "E_JOB",
  "E_KEY",
  "E_SIZE",
  "E_STORE",
  "E_CHECKSUM",
  "E_MAGIC",
  "E_MIME",
  "E_ANIMATED",
  "E_PIXELS",
  "E_DECODE",
  "E_GEOMETRY",
  "E_SCAN",
  "E_INFECTED",
  "E_SCAN_TIMEOUT",
  "E_TIMEOUT",
  "E_OUTPUT",
  "E_RESULT",
] as const
export const MediaRejectionReasonSchema = z.enum(MEDIA_REJECTION_REASONS)
export type MediaRejectionReason = z.infer<typeof MediaRejectionReasonSchema>

/** Infrastructure, not the file: worth one more attempt. */
export const MEDIA_RETRYABLE_REJECTION_REASONS = [
  "E_STORE",
  "E_SCAN",
  "E_SCAN_TIMEOUT",
  "E_TIMEOUT",
] as const

const hex64 = z.string().regex(/^[a-f0-9]{64}$/)
const normalizerVersion = z.string().regex(/^\d+\.\d+\.\d+$/)

/** Raster formats by name — the worker's own vocabulary, not MIME types. */
export const MEDIA_IMAGE_FORMATS = ["jpeg", "png", "webp"] as const
export const MediaImageFormatSchema = z.enum(MEDIA_IMAGE_FORMATS)

export const MediaSourceImageSchema = z
  .object({
    format: MediaImageFormatSchema,
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    bytes: z.number().int().positive(),
  })
  .strict()

export const MediaPreviewImageSchema = z
  .object({
    format: z.literal("webp"),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    bytes: z.number().int().positive(),
    sha256: hex64,
  })
  .strict()

export const MediaNormalizedResultSchema = z
  .object({
    schema_version: z.literal(MEDIA_RESULT_SCHEMA_VERSION),
    result: z.literal("normalized"),
    job_id: z.string().uuid(),
    asset_id: z.string().min(1).max(128),
    kind: MediaQueueJobKindSchema,
    input_sha256: hex64,
    normalizer_version: normalizerVersion,
    scan: z.literal("clean"),
    source: MediaSourceImageSchema,
    preview: MediaPreviewImageSchema,
    /**
     * The key the worker actually uploaded the preview to, or `null` when the
     * PUT failed (D-39 decision 15). It is private: `preview_key` says "this
     * asset has a derivative", `public_derivative_key` says "it is published".
     */
    preview_key: z.string().min(1).max(512).nullable(),
    exif_stripped: z.literal(true),
    normalized_at: z.string().datetime(),
  })
  .strict()

export const MediaRejectedResultSchema = z
  .object({
    schema_version: z.literal(MEDIA_RESULT_SCHEMA_VERSION),
    result: z.literal("rejected"),
    job_id: z.string().max(128).nullable(),
    asset_id: z.string().max(128).nullable(),
    kind: MediaQueueJobKindSchema.nullable(),
    input_sha256: hex64.nullable(),
    reason: MediaRejectionReasonSchema,
    retryable: z.boolean(),
    normalizer_version: normalizerVersion,
    rejected_at: z.string().datetime(),
  })
  .strict()

export const MediaResultSchema = z.discriminatedUnion("result", [
  MediaNormalizedResultSchema,
  MediaRejectedResultSchema,
])

export type MediaResult = z.infer<typeof MediaResultSchema>
export type MediaNormalizedResult = z.infer<typeof MediaNormalizedResultSchema>
export type MediaRejectedResult = z.infer<typeof MediaRejectedResultSchema>

/** 200 body: what the sink recorded, never the object key or a hash. */
export const MediaResultReceiptSchema = z
  .object({
    asset_id: z.string().min(1).max(128),
    state: CommissionAssetStateSchema,
    outcome: z.enum(["normalized", "rejected"]),
    replayed: z.boolean(),
  })
  .strict()

export type MediaResultReceipt = z.infer<typeof MediaResultReceiptSchema>
