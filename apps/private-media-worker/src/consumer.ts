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
  MediaPreviewPutSchema,
  MediaResultSchema,
  buildRejectedResult,
  rejectionReasonOf,
} from "./result.ts"
import type { MediaPreviewPut, MediaResult, RejectionReason } from "./result.ts"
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

/**
 * `preview_put` is required on the producer side (`packages/contracts`), but the
 * consumer tolerates its absence: a job enqueued before the finalize step minted
 * the PUT must still deliver its scan verdict, reporting `preview_key: null`.
 *
 * Shape is the exact `MediaPreviewPutSchema` from the contract.
 */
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
    preview_put: MediaPreviewPutSchema.optional(),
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
  /**
   * The preview PUT is fail-soft: a failure is logged as `E_PREVIEW_UPLOAD`, the
   * result carries `preview_key: null`, and the scan verdict is still delivered.
   * Injected so tests never open a socket.
   */
  fetchImpl?: typeof fetch
  previewUploadTimeoutMs?: number
  /**
   * The storage endpoint origin(s) a preview PUT may target. The runtime sets it
   * from the same `R2_PRIVATE_ENDPOINT` the read store uses, so a compromised
   * queue cannot redirect the normalized photograph to another host; a test that
   * leaves it unset gets the scheme rule (https, or loopback http) instead.
   */
  previewOrigins?: readonly string[]
}

export type ProcessedMediaJob = {
  result: MediaResult
  /**
   * Normalized WebP bytes. They stay in the supervisor: uploaded straight to the
   * presigned key, never delivered, logged or written into the result document.
   */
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

/**
 * Upload budget. The presigned URL itself lives for `UPLOAD_INTENT_TTL_SECONDS`
 * (900 s), but a queue slot must not be held by a stalled PUT.
 */
export const PREVIEW_UPLOAD_TIMEOUT_MS = 10_000

/** The stable code a fail-soft preview failure logs. */
export const PREVIEW_UPLOAD_FAILED_CODE = "E_PREVIEW_UPLOAD"

/** Headers the contract names for the derivative PUT, added only if absent. */
const REQUIRED_UPLOAD_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "content-type": "image/webp",
  "if-none-match": "*",
})

/**
 * Send the headers Medusa minted, verbatim, and guarantee the two the contract
 * names when a producer omitted them. Only names/values are copied — the URL,
 * the key and the bytes never reach a log sink.
 */
export function uploadHeaders(headers: Record<string, string>): Record<string, string> {
  const merged: Record<string, string> = { ...headers }
  const present = new Set(Object.keys(merged).map((name) => name.toLowerCase()))
  for (const [name, value] of Object.entries(REQUIRED_UPLOAD_HEADERS)) {
    if (!present.has(name)) merged[name] = value
  }
  return merged
}

export type PreviewUploadOutcome =
  | { ok: true; status: number }
  | { ok: false; status: number | null; errorName: string }

/**
 * Where a preview may be written (D-39).
 *
 * The URL arrives in the job, which the worker treats as trusted (the queue is
 * Medusa's), but a compromised queue would otherwise be able to name an attacker
 * host and exfiltrate the normalized photograph. TLS everywhere, plus the plain
 * HTTP loopback form the dev storage gateway uses — the same exception the
 * upload contract already makes for browser PUTs (§8.7.3 A, DEV-STORAGE.md).
 */
export function isAllowedPreviewDestination(
  value: string,
  allowedOrigins?: readonly string[]
): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }

  // The runtime pins the origin to the configured storage endpoint, so a
  // compromised queue cannot name an attacker host at all. Both sides are
  // compared as parsed origins, which normalises case and default ports.
  if (allowedOrigins && allowedOrigins.length > 0) {
    return allowedOrigins.some((origin) => {
      try {
        return new URL(origin).origin === url.origin
      } catch {
        return false
      }
    })
  }

  // No pin (unit tests and a misconfigured boot): TLS only, plus the plain HTTP
  // loopback form the dev storage gateway uses.
  if (url.protocol === "https:") return url.hostname.length > 0
  if (url.protocol !== "http:") return false
  return url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]"
}

/**
 * One HTTP PUT of the normalized WebP to the presigned key (D-39).
 *
 * The worker holds no signing credential: the URL is scoped by Medusa to one
 * key and one content type, and this function cannot widen that scope. Any
 * outcome is returned, never thrown — the caller is fail-soft by design.
 */
export async function putPreviewObject(
  put: MediaPreviewPut,
  bytes: Uint8Array,
  options: {
    fetchImpl?: typeof fetch
    timeoutMs?: number
    /** The storage endpoint origin(s) the worker is configured for. */
    allowedOrigins?: readonly string[]
  } = {}
): Promise<PreviewUploadOutcome> {
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? PREVIEW_UPLOAD_TIMEOUT_MS

  if (!isAllowedPreviewDestination(put.url, options.allowedOrigins)) {
    return { ok: false, status: null, errorName: "E_PREVIEW_DESTINATION" }
  }

  try {
    const response = await fetchImpl(put.url, {
      method: "PUT",
      headers: uploadHeaders(put.headers),
      // A copy on the wire; the supervisor's buffer is never handed out.
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(timeoutMs),
    })
    // The response body is untrusted and useless here; release the socket.
    try {
      await response.body?.cancel()
    } catch {
      // Already consumed or unsupported — nothing to release.
    }
    if (response.ok) return { ok: true, status: response.status }
    return { ok: false, status: response.status, errorName: `HTTP_${response.status}` }
  } catch (error) {
    // A URL can carry a signature, so only the error class name is recorded.
    return {
      ok: false,
      status: null,
      errorName: error instanceof Error ? error.name : "UploadFailed",
    }
  }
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
    preview_key: null,
  }

  const validated = MediaResultSchema.safeParse(candidate)
  if (!validated.success) return reject("E_RESULT", read.sha256)

  let result = validated.data
  if (result.result === "normalized" && job.preview_put && normalized.preview.byteLength > 0) {
    const uploadStartedAt = Date.now()
    const outcome = await putPreviewObject(job.preview_put, normalized.preview, {
      fetchImpl: deps.fetchImpl,
      timeoutMs: deps.previewUploadTimeoutMs,
      allowedOrigins: deps.previewOrigins,
    })

    if (outcome.ok) {
      const keyed = MediaResultSchema.safeParse({ ...result, preview_key: job.preview_put.key })
      if (keyed.success) {
        result = keyed.data
        logEvent("info", "job.preview_uploaded", {
          job_id: result.job_id,
          asset_id: result.asset_id,
          preview_bytes: normalized.preview.byteLength,
          duration_ms: Date.now() - uploadStartedAt,
        })
      } else {
        logEvent("warn", "job.preview_upload_failed", {
          job_id: result.job_id,
          asset_id: result.asset_id,
          code: PREVIEW_UPLOAD_FAILED_CODE,
          status: null,
          error_name: "E_RESULT",
        })
      }
    } else {
      // Fail-soft: the scan verdict is not in doubt, so the result is still
      // normalized — only the derivative is missing. No URL, key or bytes here.
      logEvent("warn", "job.preview_upload_failed", {
        job_id: result.job_id,
        asset_id: result.asset_id,
        code: PREVIEW_UPLOAD_FAILED_CODE,
        status: outcome.status,
        error_name: outcome.errorName,
      })
    }
  }

  return { result, preview: normalized.preview }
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

/**
 * The mesh consumer lives beside this one in `mesh-consumer.ts` and is
 * re-exported here so the package has a single consumer entry point (§9.7 item
 * 2567 names `src/consumer.ts`). Importing this module starts nothing: the
 * workers are started by `index.ts`.
 */
export { processMeshJob, startMeshWorker } from "./mesh-consumer.ts"
