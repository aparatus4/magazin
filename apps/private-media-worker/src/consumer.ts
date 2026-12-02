import { Worker } from "bullmq"
import type { Job } from "bullmq"
import { Redis } from "ioredis"
import { z } from "zod"

import type { WorkerEnv } from "./env.ts"
import {
  IMAGE_FORMAT_BY_EXTENSION,
  IMAGE_MIME_BY_FORMAT,
  IMAGE_NORMALIZER_VERSION,
  IMAGE_SOURCE_MAX_BYTES,
  formatFromExtension,
  sniffImageFormat,
} from "./image-limits.ts"
import type { ImageFormat } from "./image-limits.ts"
import { assertImageKeyExtension, assertObjectKey } from "./keys.ts"
import { logEvent } from "./log.ts"
import { ResultDeliveryError } from "./result-client.ts"
import type { QuarantineStore } from "./quarantine-store.ts"
import {
  MEDIA_RESULT_SCHEMA_VERSION,
  MediaJobKindSchema,
  MediaResultSchema,
  buildRejectedResult,
  rejectionReasonOf,
} from "./result.ts"
import type { MediaResult, RejectionReason } from "./result.ts"
import type { ImageSandbox } from "./sandbox/adapter.ts"
import type { Scanner } from "./scanner.ts"

/**
 * One quarantined image job: claim, scan, normalize, report.
 *
 * Every step either produces a versioned result document or a rejection with a
 * stable code. The job handler never throws for a bad file — a rejection is a
 * normal outcome that Medusa records — and it never retries on its own: the
 * attempt budget belongs to Medusa's `parse_attempt_count`, not to BullMQ
 * (PLAN.md §8.7.3 B / §5.3 "issue at most three jobs").
 */

export const MEDIA_QUEUE_JOB_NAME = "private-media.image"

export const MediaJobSchema = z
  .object({
    job_id: z.string().uuid(),
    asset_id: z.string().regex(/^[A-Za-z0-9_]{1,128}$/),
    module: z.literal("commissions"),
    owner_id: z.string().regex(/^[A-Za-z0-9_]{1,64}$/),
    kind: MediaJobKindSchema,
    object_key: z.string().min(1).max(512),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    byte_size: z.number().int().positive(),
    declared_content_type: z.enum(["image/jpeg", "image/png", "image/webp"]),
  })
  .strict()

export type MediaJob = z.infer<typeof MediaJobSchema>

export type ProcessDeps = {
  store: QuarantineStore
  scanner: Scanner
  sandbox: ImageSandbox
  /**
   * Delivery of the finished document to Medusa's internal sink. Optional so the
   * pipeline stays unit-testable without a server; the real runtime always wires
   * it, and a failure is a failed job (the asset stays `processing` and the
   * expiry sweep resolves it) rather than a silent skipped result.
   */
  deliver?: (result: MediaResult) => Promise<unknown>
  now?: () => Date
}

export type ProcessedMediaJob = {
  result: MediaResult
  /** Normalized WebP bytes. Dropped by the current runtime; see README. */
  preview: Buffer | null
}

const FORMAT_BY_MIME: Readonly<Record<string, ImageFormat>> = Object.freeze({
  "image/jpeg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
})

function mimeForFormat(format: ImageFormat): string {
  return IMAGE_MIME_BY_FORMAT[format]
}

export async function processMediaJob(raw: unknown, deps: ProcessDeps): Promise<ProcessedMediaJob> {
  const now = deps.now ?? (() => new Date())
  const parsed = MediaJobSchema.safeParse(raw)
  if (!parsed.success) {
    return { result: buildRejectedResult({ reason: "E_JOB", now: now() }), preview: null }
  }

  const job = parsed.data
  const identity = { job_id: job.job_id, asset_id: job.asset_id, kind: job.kind }
  const reject = (reason: RejectionReason, inputSha256?: string | null): ProcessedMediaJob => ({
    result: buildRejectedResult({ reason, now: now(), job: identity, inputSha256: inputSha256 ?? null }),
    preview: null,
  })

  // 1. Key shape and ownership prefix. The queue message is untrusted input.
  let extension: string
  try {
    extension = assertImageKeyExtension(job.object_key)
    assertObjectKey(job.object_key, { module: job.module, ownerId: job.owner_id })
  } catch {
    return reject("E_KEY")
  }

  const extensionFormat = formatFromExtension(extension)
  const declaredFormat = FORMAT_BY_MIME[job.declared_content_type]
  if (!extensionFormat || !declaredFormat || extensionFormat !== declaredFormat) return reject("E_MIME")

  // 2. Claimed size is a hint, but a hint above the cap can be refused for free.
  if (job.byte_size > IMAGE_SOURCE_MAX_BYTES) return reject("E_SIZE")

  // 3. Read the exact quarantined bytes; the digest is verified while streaming.
  let read
  try {
    read = await deps.store.read(job.object_key, {
      maxBytes: IMAGE_SOURCE_MAX_BYTES,
      expectedSha256: job.sha256,
    })
  } catch (error) {
    return reject(rejectionReasonOf(error))
  }

  // 4. Magic bytes are the truth; the extension and Content-Type were claims.
  const sniffed = sniffImageFormat(read.bytes)
  if (!sniffed || sniffed !== declaredFormat) return reject("E_MAGIC", read.sha256)

  // 5. Malware scanning happens on the original bytes, before any decoding.
  let verdict
  try {
    verdict = await deps.scanner.scan(read.bytes)
  } catch {
    return reject("E_SCAN", read.sha256)
  }
  if (verdict.verdict === "infected") return reject("E_INFECTED", read.sha256)
  if (verdict.verdict === "error") return reject(verdict.code, read.sha256)

  // 6. Decode and re-encode inside the isolated child process.
  let normalized
  try {
    normalized = await deps.sandbox(read.bytes)
  } catch (error) {
    return reject(rejectionReasonOf(error), read.sha256)
  }

  const candidate = {
    schema_version: MEDIA_RESULT_SCHEMA_VERSION,
    result: "normalized" as const,
    job_id: job.job_id,
    asset_id: job.asset_id,
    kind: job.kind,
    input_sha256: read.sha256,
    normalizer_version: IMAGE_NORMALIZER_VERSION,
    scan: "clean" as const,
    source: normalized.source,
    preview: normalized.previewMeta,
    exif_stripped: true as const,
    normalized_at: now().toISOString(),
  }

  const validated = MediaResultSchema.safeParse(candidate)
  if (!validated.success) return reject("E_RESULT", read.sha256)

  return { result: validated.data, preview: normalized.preview }
}

export type MediaWorkerRuntime = {
  worker: Worker
  connection: Redis
  close: () => Promise<void>
}

/**
 * Queue wiring. The queue name, Redis URL, and concurrency come from validated
 * configuration; `attempts` is deliberately 1 because retry accounting lives in
 * Medusa (see above).
 */
export function startMediaWorker(env: WorkerEnv, deps: ProcessDeps): MediaWorkerRuntime {
  const connection = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: false,
  })

  const worker = new Worker(
    env.QUEUE_NAME,
    async (job: Job) => {
      const startedAt = Date.now()
      const payload = job.data as Record<string, unknown> | null
      const claimedJobId = typeof payload?.job_id === "string" ? payload.job_id : null

      if (typeof job.id === "string" && claimedJobId !== null && job.id !== claimedJobId) {
        logEvent("warn", "job.identity_mismatch", { job_id: claimedJobId, queue_job_id: job.id })
        return { result: "rejected", reason: "E_JOB" }
      }

      const { result } = await processMediaJob(payload, deps)
      const duration = Date.now() - startedAt

      if (result.result === "normalized") {
        logEvent("info", "job.normalized", {
          job_id: result.job_id,
          asset_id: result.asset_id,
          kind: result.kind,
          input_sha256: result.input_sha256.slice(0, 12),
          preview_bytes: result.preview.bytes,
          source_bytes: result.source.bytes,
          duration_ms: duration,
        })
      } else {
        logEvent("warn", "job.rejected", {
          job_id: result.job_id,
          asset_id: result.asset_id,
          kind: result.kind,
          reason: result.reason,
          retryable: result.retryable,
          duration_ms: duration,
        })
      }

      // The result reaches Medusa before the job counts as done. A refusal is
      // final (the code is logged and the job fails); a delivery failure is
      // retried inside the client, then surfaced as a failed job — the asset
      // stays `processing` and the expiry sweep resolves it.
      if (deps.deliver) {
        try {
          await deps.deliver(result)
        } catch (error) {
          logEvent("error", "job.result_undelivered", {
            job_id: result.job_id,
            asset_id: result.asset_id,
            code: error instanceof ResultDeliveryError ? error.code : "DELIVERY_FAILED",
            retryable: error instanceof ResultDeliveryError ? error.retryable : true,
          })
          throw error
        }
      }

      return result
    },
    {
      connection,
      concurrency: env.WORKER_CONCURRENCY,
      autorun: true,
    },
  )

  worker.on("failed", (job, error) => {
    logEvent("error", "job.failed", {
      job_id: typeof job?.id === "string" ? job.id : null,
      error_name: error.name,
    })
  })
  worker.on("error", (error) => {
    logEvent("error", "worker.error", { error_name: error.name })
  })

  return {
    worker,
    connection,
    close: async () => {
      await worker.close()
      await connection.quit()
    },
  }
}

/** Exposed for tests: the MIME↔format mapping the pipeline enforces. */
export const __mimeMapForTest = { FORMAT_BY_MIME, formatFor: mimeForFormat, extensionMap: IMAGE_FORMAT_BY_EXTENSION }
