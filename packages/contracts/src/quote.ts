import { z } from "zod"

import { isAllowedUploadUrl, PRIVATE_OBJECT_KEY_PATTERN } from "./commission"
import {
  MESH_REJECTION_REASONS,
  MESH_REVIEW_REASONS,
  MESH_UNITS,
  MESH_VALID_RESULTS,
} from "./mesh-analysis"

export const QUOTE_STATUSES = [
  "draft",
  "upload_pending",
  "quarantined",
  "processing",
  "review_required",
  "estimated",
  "sent",
  "accepted",
  "converted",
  "expired",
  "cancelled",
  "rejected",
] as const

export type QuoteStatus = (typeof QUOTE_STATUSES)[number]

export const QuoteStatusSchema = z.enum(QUOTE_STATUSES)

/**
 * The legal edges (§9.7 item 2561).
 *
 * Derived from the flow the checklist describes, not from a customer-facing
 * workflow: the customer opens a draft, uploads, the pipeline moves it through
 * quarantine and parsing, the studio prices it and sends it, and the customer
 * accepts it once. `expired`, `cancelled` and `rejected` end the lifecycle.
 *
 * Two rules worth naming:
 *
 * - A **sent** quote cannot be replaced by a new upload. The price the customer
 *   is looking at belongs to revision N, so a revision N+1 has to go back
 *   through review (`sent>review_required` is deliberately absent; staff reopen
 *   by cancelling and the customer starts again, or staff sends a new revision).
 * - `accepted>converted` is the only forward edge out of `accepted`: a quote is
 *   converted once, and a second conversion is a stale acceptance (the
 *   Quote↔Order link refuses it too).
 */
export const QUOTE_TRANSITIONS: Record<QuoteStatus, readonly QuoteStatus[]> = {
  draft: ["upload_pending", "cancelled"],
  upload_pending: ["quarantined", "cancelled"],
  quarantined: ["processing", "rejected", "cancelled"],
  processing: ["review_required", "estimated", "rejected", "cancelled"],
  review_required: [
    "upload_pending",
    "estimated",
    "sent",
    "rejected",
    "cancelled",
  ],
  estimated: ["upload_pending", "sent", "review_required", "cancelled"],
  sent: ["accepted", "expired", "cancelled"],
  accepted: ["converted", "cancelled"],
  converted: [],
  expired: [],
  cancelled: [],
  rejected: [],
}

export const QUOTE_TRANSITION_EDGES = (
  Object.keys(QUOTE_TRANSITIONS) as QuoteStatus[]
).flatMap((from) => QUOTE_TRANSITIONS[from].map((to) => `${from}>${to}` as const))

export type QuoteTransitionEdge = (typeof QUOTE_TRANSITION_EDGES)[number]

export function isQuoteTransitionAllowed(
  from: string,
  to: string,
): to is QuoteStatus {
  return (
    QUOTE_STATUSES.includes(from as QuoteStatus) &&
    QUOTE_STATUSES.includes(to as QuoteStatus) &&
    QUOTE_TRANSITIONS[from as QuoteStatus].includes(to as QuoteStatus)
  )
}

export const QuoteStatusTransitionSchema = z
  .object({
    from: QuoteStatusSchema,
    to: QuoteStatusSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!isQuoteTransitionAllowed(value.from, value.to)) {
      ctx.addIssue({
        code: "custom",
        path: ["to"],
        message: `illegal transition ${value.from}>${value.to}`,
      })
    }
  })

/**
 * Instant-quote intake envelope (PLAN.md §11 D-40).
 *
 * Measured on trimesh 5.2.2: a parse costs ~0.7 KB of RAM per triangle, so the
 * old 100 MiB / 2M-triangle envelope needed a 2 GiB sandbox to produce an
 * estimate nobody had asked for. 25 MiB / 750k triangles costs ~0.37 GB before
 * topology work and keeps the media sandbox on a 4 GB host. Anything larger is
 * refused in preflight and quoted by hand after the customer contacts the
 * studio; it is never uploaded, scanned or parsed.
 */
export const QUOTE_INTAKE_MAX_BYTES = 25 * 1024 * 1024
export const QUOTE_MAX_TRIANGLES = 750_000

/** The only formats the parser accepts; the allowlist lives here once. */
export const QUOTE_MESH_EXTENSIONS = ["stl", "obj", "3mf"] as const
export type QuoteMeshExtension = (typeof QUOTE_MESH_EXTENSIONS)[number]

/**
 * The canonical `Content-Type` per extension, server-owned (§9.7 item 2563).
 *
 * A browser states its own type and a client that uploads with the wrong one
 * must be refused rather than trusted, so the presigned PUT signs the value
 * from this table and finalize compares the object's own header against it.
 */
export const QUOTE_MODEL_CONTENT_TYPES = [
  "model/stl",
  "model/obj",
  "model/3mf",
] as const
export type QuoteModelContentType = (typeof QUOTE_MODEL_CONTENT_TYPES)[number]

export const QUOTE_MODEL_CONTENT_TYPE_BY_EXTENSION = {
  stl: "model/stl",
  obj: "model/obj",
  "3mf": "model/3mf",
} as const satisfies Record<QuoteMeshExtension, QuoteModelContentType>

export function canonicalModelContentType(
  extension: QuoteMeshExtension,
): QuoteModelContentType {
  return QUOTE_MODEL_CONTENT_TYPE_BY_EXTENSION[extension]
}

export const CreateQuoteInputSchema = z
  .object({
    process_key: z.string().trim().min(1).max(48),
    material_key: z.string().trim().min(1).max(48),
    finish_key: z.string().trim().min(1).max(48),
    quantity: z.number().int().min(1).max(100),
    infill_percent: z.number().min(0).max(100).optional(),
    layer_height_mm: z.number().positive().max(10).optional(),
    customer_notes: z.string().trim().max(2000).optional(),
  })
  .strict()

export const CreateUploadIntentSchema = z
  .object({
    extension: z.enum(QUOTE_MESH_EXTENSIONS),
    byte_size: z.number().int().positive().max(QUOTE_INTAKE_MAX_BYTES),
    declared_content_type: z.string().trim().max(128).optional(),
    client_sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  })
  .strict()

export const UploadHeadersSchema = z
  .object({
    "content-type": z.string().min(1).max(128),
    "if-none-match": z.literal("*"),
    "x-amz-meta-intent": z.string().min(1).max(128),
    "x-amz-checksum-sha256": z.string().optional(),
  })
  .strict()

export const UploadIntentSchema = z
  .object({
    asset_id: z.string().min(1).max(128),
    upload_url: z.string().url().refine(isAllowedUploadUrl),
    upload_token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    required_headers: UploadHeadersSchema,
    max_bytes: z.number().int().positive().max(QUOTE_INTAKE_MAX_BYTES),
    expires_at: z.string().datetime(),
  })
  .strict()

export const AcceptQuoteSchema = z
  .object({
    expected_aggregate_version: z.number().int().positive(),
    accepted_spec_revision: z.number().int().positive(),
    snapshot_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()

export const QuotePriceSnapshotSchema = z
  .object({
    schema_version: z.literal(1),
    pricing_version: z.string().min(1).max(64),
    currency_code: z.string().regex(/^[a-z]{3}$/),
    quantity: z.number().int().min(1).max(100),
    volume_cm3: z.number().finite().nonnegative(),
    machine_seconds: z.number().finite().nonnegative(),
    material_rate_minor_per_cm3: z.number().finite().nonnegative(),
    machine_rate_minor_per_second: z.number().finite().nonnegative(),
    unit_minor: z.number().int().positive(),
    total_minor: z.number().int().positive(),
    setup_minor: z.number().int().nonnegative(),
    material_minor: z.number().int().nonnegative(),
    machine_minor: z.number().int().nonnegative(),
    postprocess_minor: z.number().int().nonnegative(),
    minimum_minor: z.number().int().nonnegative(),
    margin_bps: z.number().int().nonnegative().max(100_000),
    rounding: z.literal("ceil_each_component_then_total"),
  })
  .strict()

/* ------------------------------------------------------------------------- *
 * Server-side capabilities (§9.7 item 2555)
 *
 * Option keys are data, not code: the studio's approved processes, materials
 * and finishes live in a versioned document the server owns, and a quote is
 * validated against that document before a row exists. Nothing here seeds a
 * key — the document is supplied (item 2573 owns its first real instance) and
 * this file owns only its shape and the one function that honours it.
 * ------------------------------------------------------------------------- */

export const QUOTE_OPTION_KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/

export const QuoteOptionKeySchema = z
  .string()
  .regex(QUOTE_OPTION_KEY_PATTERN, "a lowercase option key")

/** The machine envelope in millimetres: what a process can actually build. */
export const QuoteBuildEnvelopeSchema = z
  .object({
    x_mm: z.number().finite().positive().max(200_000),
    y_mm: z.number().finite().positive().max(200_000),
    z_mm: z.number().finite().positive().max(200_000),
  })
  .strict()
export type QuoteBuildEnvelope = z.infer<typeof QuoteBuildEnvelopeSchema>

/** An inclusive permitted interval (`min <= value <= max`). */
export const QuoteOptionRangeSchema = z
  .object({
    min: z.number().finite().nonnegative(),
    max: z.number().finite().positive(),
  })
  .strict()
  .refine((range) => range.min < range.max, "min must be below max")
export type QuoteOptionRange = z.infer<typeof QuoteOptionRangeSchema>

/** A finish belongs to a material: "matte PLA" is not "matte resin". */
export const QuoteFinishCapabilitySchema = z
  .object({
    key: QuoteOptionKeySchema,
    label: z.string().trim().min(1).max(120),
  })
  .strict()
export type QuoteFinishCapability = z.infer<typeof QuoteFinishCapabilitySchema>

export const QuoteMaterialCapabilitySchema = z
  .object({
    key: QuoteOptionKeySchema,
    label: z.string().trim().min(1).max(120),
    finishes: z.array(QuoteFinishCapabilitySchema).min(1).max(12),
  })
  .strict()
export type QuoteMaterialCapability = z.infer<
  typeof QuoteMaterialCapabilitySchema
>

export const QuoteProcessCapabilitySchema = z
  .object({
    key: QuoteOptionKeySchema,
    label: z.string().trim().min(1).max(120),
    extensions: z.array(z.enum(QUOTE_MESH_EXTENSIONS)).min(1).max(3),
    build_envelope_mm: QuoteBuildEnvelopeSchema,
    /**
     * Capped by the intake envelope on purpose: a capabilities document can
     * narrow D-40 but can never widen it past what the parser sandbox is
     * sized for.
     */
    max_triangles: z.number().int().positive().max(QUOTE_MAX_TRIANGLES),
    materials: z.array(QuoteMaterialCapabilitySchema).min(1).max(24),
    /** `null` means the process does not expose the knob at all. */
    infill_percent: QuoteOptionRangeSchema.nullable(),
    layer_height_mm: QuoteOptionRangeSchema.nullable(),
    turnaround_business_days: z.number().int().positive().max(90),
  })
  .strict()
export type QuoteProcessCapability = z.infer<
  typeof QuoteProcessCapabilitySchema
>

function hasUniqueKeys(items: readonly { key: string }[]): boolean {
  return new Set(items.map((item) => item.key)).size === items.length
}

export const QUOTE_CAPABILITIES_SCHEMA_VERSION = 1

/**
 * The document itself. Duplicate keys are refused rather than accepted with
 * "last one wins": a stored configuration that resolves two ways would price
 * one model as another, and the mistake is cheap to catch at load.
 */
export const QuoteCapabilitiesSchema = z
  .object({
    schema_version: z.literal(QUOTE_CAPABILITIES_SCHEMA_VERSION),
    capabilities_version: z.string().min(1).max(64),
    processes: z.array(QuoteProcessCapabilitySchema).min(1).max(12),
  })
  .strict()
  .refine(
    (caps) => hasUniqueKeys(caps.processes),
    "duplicate process key",
  )
  .refine(
    (caps) => caps.processes.every((process) => hasUniqueKeys(process.materials)),
    "duplicate material key inside a process",
  )
  .refine(
    (caps) =>
      caps.processes.every((process) =>
        process.materials.every((material) => hasUniqueKeys(material.finishes)),
      ),
    "duplicate finish key inside a material",
  )
export type QuoteCapabilities = z.infer<typeof QuoteCapabilitiesSchema>

export const QUOTE_OPTION_REFUSAL_CODES = [
  "UNKNOWN_PROCESS",
  "UNKNOWN_MATERIAL",
  "UNKNOWN_FINISH",
  "INFILL_NOT_SUPPORTED",
  "INFILL_OUT_OF_RANGE",
  "LAYER_HEIGHT_NOT_SUPPORTED",
  "LAYER_HEIGHT_OUT_OF_RANGE",
] as const
export type QuoteOptionRefusalCode =
  (typeof QUOTE_OPTION_REFUSAL_CODES)[number]

export interface QuoteOptionSelection {
  process_key: string
  material_key: string
  finish_key: string
  infill_percent?: number | undefined
  layer_height_mm?: number | undefined
}

export type QuoteOptionResolution =
  | {
      ok: true
      process: QuoteProcessCapability
      material: QuoteMaterialCapability
      finish: QuoteFinishCapability
    }
  | { ok: false; code: QuoteOptionRefusalCode }

function withinRange(value: number, range: QuoteOptionRange): boolean {
  return value >= range.min && value <= range.max
}

/**
 * The one place an option triple is honoured.
 *
 * A refusal names *what* is wrong and never *what exists*: an unknown process,
 * a material from another process and a typo all answer the same code for
 * their slot, so a caller cannot enumerate the capability document by probing
 * a quote form. The storefront renders its selectors from the same document,
 * so a legitimate option can never be refused.
 */
export function resolveQuoteOptions(
  selection: QuoteOptionSelection,
  capabilities: QuoteCapabilities,
): QuoteOptionResolution {
  const process = capabilities.processes.find(
    (candidate) => candidate.key === selection.process_key,
  )
  if (!process) return { ok: false, code: "UNKNOWN_PROCESS" }

  const material = process.materials.find(
    (candidate) => candidate.key === selection.material_key,
  )
  if (!material) return { ok: false, code: "UNKNOWN_MATERIAL" }

  const finish = material.finishes.find(
    (candidate) => candidate.key === selection.finish_key,
  )
  if (!finish) return { ok: false, code: "UNKNOWN_FINISH" }

  if (selection.infill_percent !== undefined) {
    if (!process.infill_percent) return { ok: false, code: "INFILL_NOT_SUPPORTED" }
    if (!withinRange(selection.infill_percent, process.infill_percent)) {
      return { ok: false, code: "INFILL_OUT_OF_RANGE" }
    }
  }

  if (selection.layer_height_mm !== undefined) {
    if (!process.layer_height_mm) {
      return { ok: false, code: "LAYER_HEIGHT_NOT_SUPPORTED" }
    }
    if (!withinRange(selection.layer_height_mm, process.layer_height_mm)) {
      return { ok: false, code: "LAYER_HEIGHT_OUT_OF_RANGE" }
    }
  }

  return { ok: true, process, material, finish }
}

/* ------------------------------------------------------------------------- *
 * Read projections: customer and staff (§9.7 item 2555)
 *
 * The two audiences read one aggregate through different lenses. Neither may
 * carry a private object key, a staging or quarantine key, a bucket, a raw
 * parser document or a hash the client did not supply: D-36 settled that a
 * delivered URL names an opaque `public_asset_id` and nothing another system
 * can dereference, and the staff preview is a signed route, not a key in a
 * payload. Both schemas are `.strict()`, so a mapper that tries to add one is
 * a failing test rather than a leak.
 * ------------------------------------------------------------------------- */

/**
 * The asset lifecycle, owned by the DML (§9.7 item 2557) and mirrored here so a
 * row can be projected without a translation table — `model.enum` spreads this
 * same tuple, so the model and the DTO cannot drift.
 *
 * `retryable_error` and `abandoned` are pipeline facts, not customer choices:
 * the first says a parse failed and a retry is allowed, the second says the
 * intent was replaced before it was ever finalized.
 */
export const QUOTE_ASSET_STATES = [
  "intent",
  "uploaded",
  "quarantined",
  "processing",
  "retryable_error",
  "accepted",
  "rejected",
  "deleted",
  "expired",
  "abandoned",
] as const
export const QuoteAssetStateSchema = z.enum(QUOTE_ASSET_STATES)
export type QuoteAssetState = (typeof QUOTE_ASSET_STATES)[number]

export const QUOTE_SCAN_STATES = [
  "pending",
  "clean",
  "infected",
  "error",
] as const
export const QuoteScanStateSchema = z.enum(QUOTE_SCAN_STATES)
export type QuoteScanState = (typeof QUOTE_SCAN_STATES)[number]

export const QuoteAssetDtoSchema = z
  .object({
    id: z.string(),
    public_asset_id: z.string().uuid(),
    /** Composed by the server from the stored name; never the stored key. */
    display_filename: z.string().min(1).max(255),
    extension: z.enum(QUOTE_MESH_EXTENSIONS),
    content_type: z.enum(QUOTE_MODEL_CONTENT_TYPES),
    state: QuoteAssetStateSchema,
    virus_scan_state: QuoteScanStateSchema,
    byte_size: z.number().int().nonnegative().nullable(),
    spec_revision: z.number().int().positive(),
    finalized_at: z.string().datetime().nullable(),
    created_at: z.string().datetime(),
  })
  .strict()
export type QuoteAssetDto = z.infer<typeof QuoteAssetDtoSchema>

/**
 * The validated analysis, projected (`GET …/[id]/analysis`).
 *
 * A rejected result carries its code and nothing else — no bounds, no volume —
 * because inventing geometry for a file the parser refused is exactly the
 * "fabricated instant price" §9.7 forbids.
 */
const QuoteAnalysisBase = z.object({
  parser_version: z.string().regex(/^\d+\.\d+\.\d+$/),
  spec_revision: z.number().int().positive(),
})

export const QuoteAnalysisDtoSchema = z.discriminatedUnion("result", [
  QuoteAnalysisBase.extend({
    result: z.enum(MESH_VALID_RESULTS),
    unit: z.enum(MESH_UNITS),
    bounds_mm: z
      .object({
        x: z.number().finite().nonnegative(),
        y: z.number().finite().nonnegative(),
        z: z.number().finite().nonnegative(),
      })
      .strict()
      .refine(
        (bounds) => Math.max(bounds.x, bounds.y, bounds.z) > 0,
        "degenerate bounds",
      ),
    volume_mm3: z.number().finite().nonnegative(),
    vertex_count: z.number().int().nonnegative(),
    triangle_count: z.number().int().nonnegative(),
    component_count: z.number().int().nonnegative(),
    watertight: z.boolean(),
    manifold: z.boolean(),
    reasons: z.array(z.enum(MESH_REVIEW_REASONS)).max(8),
  }).strict(),
  QuoteAnalysisBase.extend({
    result: z.literal("rejected"),
    reason: z.enum(MESH_REJECTION_REASONS),
  }).strict(),
])
export type QuoteAnalysisDto = z.infer<typeof QuoteAnalysisDtoSchema>

export const QuoteEventDtoSchema = z
  .object({
    id: z.string(),
    event_type: z.string(),
    from_status: z.enum(QUOTE_STATUSES).nullable(),
    to_status: z.enum(QUOTE_STATUSES).nullable(),
    actor_type: z.enum(["customer", "user", "system", "worker"]),
    public_message: z.string().nullable(),
    aggregate_version: z.number().int().positive(),
    spec_revision: z.number().int().positive(),
    created_at: z.string().datetime(),
  })
  .strict()
export type QuoteEventDto = z.infer<typeof QuoteEventDtoSchema>

/**
 * `pricing` and `pricing_snapshot_sha256` travel together or not at all: the
 * customer's accept call echoes the digest, so a price the DTO cannot prove is
 * a price the customer cannot accept.
 */
function pricingPairIsCoherent(value: {
  pricing: unknown
  pricing_snapshot_sha256: string | null
}): boolean {
  return (value.pricing === null) === (value.pricing_snapshot_sha256 === null)
}

const PRICE_DRIFT_MESSAGE =
  "pricing and pricing_snapshot_sha256 must both be present or both null"

export const QuoteDtoSchema = z
  .object({
    id: z.string(),
    status: z.enum(QUOTE_STATUSES),
    process_key: z.string(),
    material_key: z.string(),
    finish_key: z.string(),
    quantity: z.number().int().min(1).max(100),
    infill_percent: z.number().nullable(),
    layer_height_mm: z.number().nullable(),
    customer_notes: z.string().nullable(),
    aggregate_version: z.number().int().positive(),
    spec_revision: z.number().int().positive(),
    pricing: QuotePriceSnapshotSchema.nullable(),
    pricing_snapshot_sha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    analysis: QuoteAnalysisDtoSchema.nullable(),
    assets: z.array(QuoteAssetDtoSchema),
    events: z.array(QuoteEventDtoSchema),
    expires_at: z.string().datetime().nullable(),
    accepted_at: z.string().datetime().nullable(),
    created_at: z.string().datetime(),
    updated_at: z.string().datetime(),
  })
  .strict()
  .refine(pricingPairIsCoherent, PRICE_DRIFT_MESSAGE)
export type QuoteDto = z.infer<typeof QuoteDtoSchema>

/** The list projection: no assets, events or analysis per row. */
export const QuoteSummaryDtoSchema = z
  .object({
    id: z.string(),
    status: z.enum(QUOTE_STATUSES),
    process_key: z.string(),
    material_key: z.string(),
    finish_key: z.string(),
    quantity: z.number().int().min(1).max(100),
    aggregate_version: z.number().int().positive(),
    spec_revision: z.number().int().positive(),
    pricing: QuotePriceSnapshotSchema.nullable(),
    expires_at: z.string().datetime().nullable(),
    created_at: z.string().datetime(),
    updated_at: z.string().datetime(),
  })
  .strict()
export type QuoteSummaryDto = z.infer<typeof QuoteSummaryDtoSchema>

/** Staff see the retry and job facts the customer never needs. No keys. */
export const AdminQuoteAssetDtoSchema = z
  .object({
    id: z.string(),
    public_asset_id: z.string().uuid(),
    display_filename: z.string().min(1).max(255),
    extension: z.enum(QUOTE_MESH_EXTENSIONS),
    content_type: z.enum(QUOTE_MODEL_CONTENT_TYPES),
    state: QuoteAssetStateSchema,
    virus_scan_state: QuoteScanStateSchema,
    byte_size: z.number().int().nonnegative().nullable(),
    spec_revision: z.number().int().positive(),
    analysis_job_id: z.string().uuid().nullable(),
    finalize_attempt_count: z.number().int().nonnegative(),
    parse_attempt_count: z.number().int().nonnegative(),
    finalized_at: z.string().datetime().nullable(),
    created_at: z.string().datetime(),
  })
  .strict()
export type AdminQuoteAssetDto = z.infer<typeof AdminQuoteAssetDtoSchema>

/**
 * The staff lens on the audit trail (§9.7 item 2577).
 *
 * `private_note` is the one field a customer projection must never carry: an
 * internal remark about an ambiguous model is not a message to the customer.
 * The customer-facing `QuoteEventDtoSchema` stays as it is, and the two schemas
 * are strict, so a handler that emits the wrong lens fails at `.parse`.
 */
export const AdminQuoteEventDtoSchema = QuoteEventDtoSchema.extend({
  private_note: z.string().nullable(),
}).strict()
export type AdminQuoteEventDto = z.infer<typeof AdminQuoteEventDtoSchema>

export const AdminQuoteDtoSchema = z
  .object({
    id: z.string(),
    status: z.enum(QUOTE_STATUSES),
    owner_customer_id: z.string(),
    assigned_staff_user_id: z.string().nullable(),
    process_key: z.string(),
    material_key: z.string(),
    finish_key: z.string(),
    quantity: z.number().int().min(1).max(100),
    infill_percent: z.number().nullable(),
    layer_height_mm: z.number().nullable(),
    customer_notes: z.string().nullable(),
    aggregate_version: z.number().int().positive(),
    spec_revision: z.number().int().positive(),
    pricing: QuotePriceSnapshotSchema.nullable(),
    pricing_snapshot_sha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    analysis: QuoteAnalysisDtoSchema.nullable(),
    assets: z.array(AdminQuoteAssetDtoSchema),
    events: z.array(AdminQuoteEventDtoSchema),
    /**
     * The conversions this quote already produced (§9.7 item 2577's "order
     * links"). One accepted quote converts once, but a cart is a checkout
     * attempt and an order is the result, so both are listed by id only — the
     * board links out to Medusa's own order page rather than copying order data.
     */
    order_ids: z.array(z.string()),
    cart_ids: z.array(z.string()),
    expires_at: z.string().datetime().nullable(),
    accepted_at: z.string().datetime().nullable(),
    created_at: z.string().datetime(),
    updated_at: z.string().datetime(),
  })
  .strict()
  .refine(pricingPairIsCoherent, PRICE_DRIFT_MESSAGE)
export type AdminQuoteDto = z.infer<typeof AdminQuoteDtoSchema>

export const AdminQuoteSummaryDtoSchema = z
  .object({
    id: z.string(),
    status: z.enum(QUOTE_STATUSES),
    owner_customer_id: z.string(),
    assigned_staff_user_id: z.string().nullable(),
    process_key: z.string(),
    material_key: z.string(),
    finish_key: z.string(),
    quantity: z.number().int().min(1).max(100),
    aggregate_version: z.number().int().positive(),
    spec_revision: z.number().int().positive(),
    pricing: QuotePriceSnapshotSchema.nullable(),
    expires_at: z.string().datetime().nullable(),
    created_at: z.string().datetime(),
    updated_at: z.string().datetime(),
  })
  .strict()
export type AdminQuoteSummaryDto = z.infer<typeof AdminQuoteSummaryDtoSchema>

export { MeshAnalysisResultSchema } from "./mesh-analysis"
export type { MeshAnalysisResult } from "./mesh-analysis"

export type CreateQuoteInput = z.infer<typeof CreateQuoteInputSchema>
export type CreateUploadIntentInput = z.infer<typeof CreateUploadIntentSchema>
export type UploadIntent = z.infer<typeof UploadIntentSchema>
export type AcceptQuote = z.infer<typeof AcceptQuoteSchema>
export type QuotePriceSnapshot = z.infer<typeof QuotePriceSnapshotSchema>

/* ------------------------------------------------------------------------- *
 * Mesh-analysis jobs (§9.7 items 2566/2567)
 *
 * The queue payload is named here once so the Medusa publisher and the worker
 * supervisor cannot drift. It carries identities plus the one read target
 * D-52 added — no URL, no filename, no size claim, no owner id.
 * bytes: the plan (§9.7 item 2564) is explicit that a Redis payload holds
 * `asset_id`, `quote_id`, `job_id`, `spec_revision` and the trusted hash, and
 * nothing else.
 * ------------------------------------------------------------------------- */

export const QUOTE_ANALYSIS_QUEUE_NAME = "forma-quote-analysis"
export const QUOTE_ANALYSIS_JOB_NAME = "quote.mesh-analysis"

export const QuoteAnalysisJobSchema = z
  .object({
    job_id: z.string().uuid(),
    /** The same shapes the worker enforces, so a producer bug fails to enqueue. */
    asset_id: z.string().regex(/^[A-Za-z0-9_]{1,128}$/),
    quote_id: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
    spec_revision: z.number().int().positive(),
    /** The server-measured digest of the quarantined bytes. */
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    /**
     * The quarantine object the supervisor must read (D-52).
     *
     * The key cannot be derived: `buildQuoteObjectKey` appends a random nonce,
     * and a supervisor with no database cannot look the row up. §9.7 §2593's
     * "no object keys in queue payloads" rule was written before the worker
     * existed; a key is not a capability (the supervisor's read credential is),
     * so it travels here and still never reaches a log or the sandbox. The
     * supervisor re-validates its shape, its module and its owner segment
     * against `quote_id` before reading a byte, so a compromised queue cannot
     * redirect it to another quote's object.
     */
    object_key: z
      .string()
      .min(1)
      .max(512)
      .refine(
        (value) =>
          PRIVATE_OBJECT_KEY_PATTERN.test(value) &&
          value.startsWith("v1/quotes/") &&
          // A mesh job may only name a mesh: the worker refuses anything else,
          // and a photograph in a parse job would be dropped after an attempt
          // had already been counted.
          QUOTE_MESH_EXTENSIONS.some((extension) => value.endsWith(`.${extension}`)),
        "must be a private quote mesh object key",
      ),
  })
  .strict()
  .superRefine((job, context) => {
    // The owner segment is the quote the job names: a producer that publishes
    // another quote's object is a bug here, not something the worker must
    // discover after it has fetched the bytes.
    if (!job.object_key.startsWith(`v1/quotes/${job.quote_id}/`)) {
      context.addIssue({
        code: "custom",
        path: ["object_key"],
        message: "must belong to quote_id",
      })
    }
  })
export type QuoteAnalysisJob = z.infer<typeof QuoteAnalysisJobSchema>

/**
 * The only failure vocabulary a supervisor may report (§9.7 item 2562).
 *
 * A fixed enum is the point: a free-text `failure_code` would let a compromised
 * (or merely verbose) worker write paths, stack traces or arbitrary prose into
 * the customer's timeline.
 */
export const QUOTE_ANALYSIS_FAILURE_CODES = [
  "timeout",
  "sandbox_exit",
  "resource_limit",
  "transient_parser_error",
] as const
export type QuoteAnalysisFailureCode =
  (typeof QUOTE_ANALYSIS_FAILURE_CODES)[number]

export const QuoteAnalysisFailureSchema = z
  .object({
    job_id: z.string().uuid(),
    asset_id: z.string().min(1).max(128),
    spec_revision: z.number().int().positive(),
    failure_code: z.enum(QUOTE_ANALYSIS_FAILURE_CODES),
  })
  .strict()
export type QuoteAnalysisFailure = z.infer<typeof QuoteAnalysisFailureSchema>

/**
 * The finalize claim (§9.7 item 2564).
 *
 * Only what the browser knows: how many bytes it sent and, optionally, the
 * digest it computed. Both are claims — finalize measures the stored object and
 * never trusts either — and the size is capped by the intake envelope so a
 * claim cannot name a number the pipeline would never accept.
 */
export const FinalizeQuoteUploadSchema = z
  .object({
    claimed_byte_size: z.number().int().positive().max(QUOTE_INTAKE_MAX_BYTES),
    client_sha256_claim: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  })
  .strict()
export type FinalizeQuoteUpload = z.infer<typeof FinalizeQuoteUploadSchema>

/* ------------------------------------------------------------------------- *
 * Supervisor report transport (§9.7 item 2562)
 *
 * The analysis-failure route has no session to authenticate: the supervisor is
 * a service, not a person. So it signs the exact bytes it sent, the same shape
 * the media result sink already uses, with its own keyring and purpose prefix
 * so one credential can never satisfy the other route.
 * ------------------------------------------------------------------------- */

export const QUOTE_FAILURE_SIGNATURE_PREFIX = "forma-quote-analysis-failure.v1"
/** ±5 minutes of clock skew, after which a signed report is refused. */
export const QUOTE_FAILURE_SIGNATURE_TOLERANCE_MS = 5 * 60 * 1000
/** The report is four short fields; the route cap is slightly larger. */
export const QUOTE_FAILURE_BODY_LIMIT = "8kb"

/** Header names the supervisor sets and the route reads. */
export const QUOTE_FAILURE_HEADERS = Object.freeze({
  keyId: "x-forma-key-id",
  timestamp: "x-forma-timestamp",
  nonce: "x-forma-nonce",
  signature: "x-forma-signature",
})

/** A parser job is retried at most this many times (§9.7 item 2566). */
export const QUOTE_MAX_PARSE_ATTEMPTS = 3

/* ------------------------------------------------------------------------- *
 * Supervisor result transport (§9.7 items 2567/2590)
 *
 * The result sink is the third server-to-server surface. It gets its own
 * keyring and its own purpose prefix for the same reason the failure report
 * does: a key that can deliver a mesh analysis must not be able to report a
 * failure (and send a quote round the retry loop), and neither may satisfy the
 * media result sink.
 * ------------------------------------------------------------------------- */

export const QUOTE_RESULT_SIGNATURE_PREFIX = "forma-quote-analysis-result.v1"
/** ±5 minutes of clock skew, the same window the failure report uses. */
export const QUOTE_RESULT_SIGNATURE_TOLERANCE_MS = 5 * 60 * 1000
/** The V1 document plus envelope room; the route caps the raw body. */
export const QUOTE_RESULT_BODY_LIMIT = "64kb"

/** Same header names, separate credential: the key id selects the keyring. */
export const QUOTE_RESULT_HEADERS = QUOTE_FAILURE_HEADERS
