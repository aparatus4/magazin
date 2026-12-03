import { z } from "zod"

import { IMAGE_ALLOWED_FORMATS, IMAGE_NORMALIZER_VERSION } from "./image-limits.ts"

/**
 * Result contract handed back to Medusa for one quarantined image.
 *
 * The worker emits a small, versioned JSON document — never a path, never a
 * signed URL, never file bytes (PLAN.md §8.7.3 E9 and §9.6). Medusa validates
 * this document before persisting anything; the schema here is therefore strict
 * and additive-only within `schema_version: 1`.
 *
 * TODO(phase-3 pipeline): move this schema into `packages/contracts` when the
 * commission finalize workflow starts consuming it, so producer and consumer
 * share one definition.
 */

export const MEDIA_RESULT_SCHEMA_VERSION = 1

export const REJECTION_REASONS = [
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

export type RejectionReason = (typeof REJECTION_REASONS)[number]

/**
 * Retryable reasons describe infrastructure that might be healthy on the next
 * tick. Everything else is a property of the file or the message and would fail
 * identically forever, so it is reported as final.
 */
export const RETRYABLE_REASONS: ReadonlySet<RejectionReason> = new Set<RejectionReason>([
  "E_STORE",
  "E_SCAN",
  "E_SCAN_TIMEOUT",
  "E_TIMEOUT",
])

const hex64 = z.string().regex(/^[a-f0-9]{64}$/)
const semver = z.string().regex(/^\d+\.\d+\.\d+$/)

/**
 * One presigned PUT minted by Medusa at finalize (D-39). The worker holds no
 * signing key: the URL is scoped to one key and one content type and expires in
 * `UPLOAD_INTENT_TTL_SECONDS`. It never reaches a log line or the result
 * document — only `preview_key` does.
 *
 * Mirrors `MediaPreviewPutSchema` in `packages/contracts/src/commission.ts`
 * verbatim; this image ships without the workspace packages.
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

/**
 * Job kinds the worker will scan. `final` is the finished render a staff member
 * uploads for delivery; it is scanned and normalized exactly like a proof, and
 * the contract in `@forma/contracts` lists the same three values.
 */
export const MediaJobKindSchema = z.enum(["source_photo", "proof", "final"])
export type MediaJobKind = z.infer<typeof MediaJobKindSchema>

const SourceImageSchema = z
  .object({
    format: z.enum(IMAGE_ALLOWED_FORMATS),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    bytes: z.number().int().positive(),
  })
  .strict()

const PreviewImageSchema = z
  .object({
    format: z.literal("webp"),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    bytes: z.number().int().positive(),
    sha256: hex64,
  })
  .strict()

const NormalizedResultSchema = z
  .object({
    schema_version: z.literal(MEDIA_RESULT_SCHEMA_VERSION),
    result: z.literal("normalized"),
    job_id: z.string().uuid(),
    asset_id: z.string().min(1).max(128),
    kind: MediaJobKindSchema,
    input_sha256: hex64,
    normalizer_version: semver,
    scan: z.literal("clean"),
    source: SourceImageSchema,
    preview: PreviewImageSchema,
    exif_stripped: z.literal(true),
    normalized_at: z.string().datetime(),
    /** The uploaded derivative, or null when the fail-soft PUT failed. */
    preview_key: z.string().min(1).max(512).nullable(),
  })
  .strict()

const RejectedResultSchema = z
  .object({
    schema_version: z.literal(MEDIA_RESULT_SCHEMA_VERSION),
    result: z.literal("rejected"),
    job_id: z.string().max(128).nullable(),
    asset_id: z.string().max(128).nullable(),
    kind: MediaJobKindSchema.nullable(),
    input_sha256: hex64.nullable(),
    reason: z.enum(REJECTION_REASONS),
    retryable: z.boolean(),
    normalizer_version: semver,
    rejected_at: z.string().datetime(),
  })
  .strict()

export const MediaResultSchema = z.discriminatedUnion("result", [
  NormalizedResultSchema,
  RejectedResultSchema,
])

export type MediaResult = z.infer<typeof MediaResultSchema>
export type NormalizedMediaResult = z.infer<typeof NormalizedResultSchema>
export type RejectedMediaResult = z.infer<typeof RejectedResultSchema>
export type SourceImage = z.infer<typeof SourceImageSchema>
export type PreviewImage = z.infer<typeof PreviewImageSchema>

export function rejectionReasonOf(value: unknown): RejectionReason {
  if (typeof value === "string" && (REJECTION_REASONS as readonly string[]).includes(value)) {
    return value as RejectionReason
  }
  if (value instanceof Error) {
    const code = (value as { code?: unknown }).code
    if (typeof code === "string" && (REJECTION_REASONS as readonly string[]).includes(code)) {
      return code as RejectionReason
    }
  }
  return "E_RESULT"
}

export function buildRejectedResult(input: {
  reason: RejectionReason
  now: Date
  job?: { job_id: string; asset_id: string; kind: MediaJobKind } | null
  inputSha256?: string | null
}): RejectedMediaResult {
  return {
    schema_version: MEDIA_RESULT_SCHEMA_VERSION,
    result: "rejected",
    job_id: input.job?.job_id ?? null,
    asset_id: input.job?.asset_id ?? null,
    kind: input.job?.kind ?? null,
    input_sha256: input.inputSha256 ?? null,
    reason: input.reason,
    retryable: RETRYABLE_REASONS.has(input.reason),
    normalizer_version: IMAGE_NORMALIZER_VERSION,
    rejected_at: input.now.toISOString(),
  }
}
