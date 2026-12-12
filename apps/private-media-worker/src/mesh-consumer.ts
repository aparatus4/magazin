import { Worker } from "bullmq"
import type { Job } from "bullmq"
import { Redis } from "ioredis"

import type { WorkerEnv } from "./env.ts"
import { QUOTE_ANALYSIS_QUEUE_NAME, QuoteAnalysisJobSchema, jobExtension } from "./job-schema.ts"
import { logEvent } from "./log.ts"
import { resultMatchesJob } from "./mesh-result.ts"
import type { MeshAnalysisResult } from "./mesh-result.ts"
import { QuarantineStoreError } from "./r2-reader.ts"
import type { QuarantineStore } from "./r2-reader.ts"
import { MeshSandboxError } from "./sandbox/adapter.ts"
import type { MeshSandbox } from "./sandbox/adapter.ts"
import type {
  QuoteAnalysisFailure,
  QuoteAnalysisFailureCode,
} from "./result-client.ts"

/**
 * One quarantined mesh job: read, parse inside the sandbox, report (§9.7 items
 * 2566/2567).
 *
 * Two outcomes reach Medusa: a validated analysis result, or a failure from the
 * fixed four-code vocabulary. Neither carries a key, a path or a stack trace.
 * The handler does not throw for a bad file — a rejection is a result — and it
 * never retries on its own: the attempt budget belongs to Medusa's
 * `parse_attempt_count`, which re-enqueues through the failure workflow.
 *
 * A delivery failure *is* thrown: the asset stays `processing` and the expiry
 * sweep resolves it, exactly as the image pipeline does, rather than the job
 * reporting success for a document that never arrived.
 */

/**
 * The intake envelope's byte ceiling (§11 D-40). Mirrored from
 * `QUOTE_INTAKE_MAX_BYTES` in `@forma/contracts/quote`; this image ships
 * without the workspace packages. The parser enforces it too — this is the
 * read-side refusal, so a 30 MiB object is never pulled into the supervisor.
 */
export const QUOTE_INTAKE_MAX_BYTES = 25 * 1024 * 1024

export type MeshProcessDeps = {
  store: QuarantineStore
  sandbox: MeshSandbox
  deliverResult: (result: MeshAnalysisResult) => Promise<unknown>
  reportFailure: (failure: QuoteAnalysisFailure) => Promise<unknown>
  now?: () => Date
}

export type MeshJobOutcome =
  | { kind: "delivered"; result: MeshAnalysisResult }
  | { kind: "reported"; failure: QuoteAnalysisFailure }
  | { kind: "ignored"; reason: "E_JOB" }

/**
 * A payload whose `job_id` disagrees with its BullMQ id is not ours to settle.
 * Throwing records the job as failed (attempts: 1, so it is not re-parsed)
 * instead of acking a message nobody handled.
 */
export function assertQueueJobIdentity(queueJobId: unknown, payload: unknown): void {
  const claimed =
    typeof payload === "object" && payload !== null && typeof (payload as { job_id?: unknown }).job_id === "string"
      ? ((payload as { job_id: string }).job_id)
      : null
  if (typeof queueJobId === "string" && claimed !== null && queueJobId !== claimed) {
    throw new Error("JOB_IDENTITY_MISMATCH")
  }
}

/**
 * Read failures are infra, not verdicts: the row says the bytes exist and were
 * measured, so a mismatch means the pipeline and the bucket disagree.
 *
 * - `E_STORE` (missing/unreachable) is transient — a retry may find it.
 * - `E_SIZE` and `E_CHECKSUM` are permanent: the object cannot become the one
 *   the row describes by being read again, and a retry only burns an attempt.
 */
export function failureCodeForStoreError(code: "E_STORE" | "E_SIZE" | "E_CHECKSUM"): QuoteAnalysisFailureCode {
  switch (code) {
    case "E_STORE":
      return "transient_parser_error"
    case "E_SIZE":
    case "E_CHECKSUM":
      return "sandbox_exit"
  }
}

export function failureFor(
  job: { job_id: string; asset_id: string; spec_revision: number },
  code: QuoteAnalysisFailureCode,
): QuoteAnalysisFailure {
  return {
    job_id: job.job_id,
    asset_id: job.asset_id,
    spec_revision: job.spec_revision,
    failure_code: code,
  }
}

export async function processMeshJob(raw: unknown, deps: MeshProcessDeps): Promise<MeshJobOutcome> {
  const parsed = QuoteAnalysisJobSchema.safeParse(raw)
  if (!parsed.success) {
    // Nothing to report against: a message this malformed names no job.
    logEvent("warn", "mesh.job_invalid", { issues: parsed.error.issues.length })
    return { kind: "ignored", reason: "E_JOB" }
  }
  const job = parsed.data
  const startedAt = Date.now()
  const identity = {
    job_id: job.job_id,
    asset_id: job.asset_id,
    spec_revision: job.spec_revision,
  }

  const report = async (code: QuoteAnalysisFailureCode): Promise<MeshJobOutcome> => {
    const failure = failureFor(identity, code)
    logEvent("warn", "mesh.job_failed", {
      job_id: job.job_id,
      asset_id: job.asset_id,
      failure_code: code,
      duration_ms: Date.now() - startedAt,
    })
    await deps.reportFailure(failure)
    return { kind: "reported", failure }
  }

  // 1. Read the exact quarantined bytes. The digest is verified while streaming
  //    and the object may not exceed the intake envelope.
  let read
  try {
    read = await deps.store.read(job.object_key, {
      maxBytes: QUOTE_INTAKE_MAX_BYTES,
      expectedSha256: job.sha256,
    })
  } catch (error) {
    if (error instanceof QuarantineStoreError) {
      return await report(failureCodeForStoreError(error.code))
    }
    return await report("transient_parser_error")
  }

  // 2. Parse inside the sandbox. The sandbox returns a document, never a path.
  let result: MeshAnalysisResult
  try {
    result = await deps.sandbox(read.bytes, {
      job_id: job.job_id,
      asset_id: job.asset_id,
      spec_revision: job.spec_revision,
      sha256: job.sha256,
      extension: jobExtension(job),
    })
  } catch (error) {
    if (error instanceof MeshSandboxError) return await report(error.code)
    return await report("transient_parser_error")
  }

  // 3. The document must describe this job. A sandbox that replays another
  //    job's output, or invents a digest, must not settle this asset.
  const identityCheck = resultMatchesJob(result, job)
  if (!identityCheck.ok) {
    logEvent("error", "mesh.result_identity_mismatch", {
      job_id: job.job_id,
      asset_id: job.asset_id,
      code: identityCheck.code,
    })
    return await report("sandbox_exit")
  }

  logEvent(result.result === "rejected" ? "warn" : "info", "mesh.job_analysed", {
    job_id: result.job_id,
    asset_id: result.asset_id,
    result: result.result,
    reason: result.result === "rejected" ? result.reason : null,
    triangle_count: result.result === "rejected" ? null : result.triangle_count,
    duration_ms: Date.now() - startedAt,
  })

  // 4. Deliver before the job counts as done. A throw is a failed job; the
  //    asset stays `processing` and the sweep resolves it.
  await deps.deliverResult(result)
  return { kind: "delivered", result }
}

export type MeshWorkerRuntime = {
  worker: Worker
  connection: Redis
  close: () => Promise<void>
}

/**
 * Queue wiring for the mesh pipeline.
 *
 * `QUOTE_REDIS_URL` is a separate endpoint from Medusa's workflow-engine Redis
 * and from the media queue (§9.7 item 2567): a parse backlog must not starve
 * checkout workflows. `attempts` is 1 on purpose — the retry budget is Medusa's
 * `parse_attempt_count`, and a BullMQ retry would quietly become a fourth parse.
 */
export function startMeshWorker(env: WorkerEnv, deps: MeshProcessDeps): MeshWorkerRuntime {
  const redisUrl = env.QUOTE_REDIS_URL
  if (!redisUrl) {
    throw new Error("startMeshWorker requires QUOTE_REDIS_URL")
  }

  const connection = new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: false,
  })

  const worker = new Worker(
    QUOTE_ANALYSIS_QUEUE_NAME,
    async (job: Job) => {
      const payload = job.data as Record<string, unknown> | null

      try {
        assertQueueJobIdentity(job.id, payload)
      } catch (error) {
        logEvent("warn", "mesh.job_identity_mismatch", {
          job_id: typeof payload?.job_id === "string" ? payload.job_id : null,
          queue_job_id: typeof job.id === "string" ? job.id : null,
        })
        throw error
      }

      const outcome = await processMeshJob(payload, deps)
      return outcome
    },
    {
      connection,
      // One parse at a time: the sandbox has 2 cores and a parse takes both.
      concurrency: 1,
      autorun: true,
    },
  )

  worker.on("failed", (job, error) => {
    logEvent("error", "mesh.job_failed_to_run", {
      job_id: typeof job?.id === "string" ? job.id : null,
      error_name: error.name,
    })
  })
  worker.on("error", (error) => {
    logEvent("error", "mesh.worker_error", { error_name: error.name })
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
