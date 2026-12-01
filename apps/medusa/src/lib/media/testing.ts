import { randomUUID } from "node:crypto"

import type { MediaQueueJob } from "@forma/contracts/commission"

import type { MediaQueue } from "./queue"
import type { MediaBucket, MediaObjectHead, MediaStorage } from "./storage"

/**
 * In-memory doubles for the verification script and for HTTP tests.
 *
 * They implement the same interface as the R2/BullMQ pair, including the parts
 * that matter to the workflows: object metadata, the conditional-intent token,
 * and the exact job payload. A test can therefore prove the *decisions* (refuse
 * a wrong size, refuse a forged intent, enqueue exactly one job) without a live
 * bucket or a live Redis — and the honest gap ("the R2 adapter itself was not
 * exercised against a bucket") stays visible instead of being papered over.
 */

type StoredObject = {
  body: Buffer
  contentType: string
  metadata: Record<string, string>
}

export type MemoryMediaStorage = MediaStorage & {
  /** Simulates the browser's presigned PUT landing in staging. */
  simulateBrowserUpload(input: {
    key: string
    body: Buffer
    contentType: string
    intentToken: string
    claimedByteSize: number
  }): void
  bucket(bucket: MediaBucket): Map<string, StoredObject>
  reset(): void
}

export function createMemoryMediaStorage(): MemoryMediaStorage {
  const buckets: Record<MediaBucket, Map<string, StoredObject>> = {
    staging: new Map(),
    quarantine: new Map(),
  }

  const toHead = (object: StoredObject | undefined): MediaObjectHead | null =>
    object
      ? { byteSize: object.body.byteLength, contentType: object.contentType, metadata: object.metadata }
      : null

  return {
    async signStagingPut(input) {
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000)
      return {
        url: `https://memory.invalid/${input.key}?X-Amz-Signature=memory`,
        headers: {
          "content-type": input.contentType,
          "if-none-match": "*",
          "x-amz-meta-intent": input.intentToken,
        },
        expiresAt,
      }
    },
    async head(bucket, key) {
      return toHead(buckets[bucket].get(key))
    },
    async read(bucket, key, { maxBytes }) {
      const object = buckets[bucket].get(key)
      if (!object) throw new Error("OBJECT_MISSING")
      if (object.body.byteLength > maxBytes) throw new Error("OBJECT_TOO_LARGE")
      return object.body
    },
    async put(bucket, key, body, contentType, metadata) {
      // The real bucket refuses an overwrite via `if-none-match: *` on the
      // presigned PUT; the quarantine write is a plain server-side PUT and does
      // overwrite, matching the adapter.
      buckets[bucket].set(key, { body, contentType, metadata: metadata ?? {} })
    },
    async remove(bucket, key) {
      buckets[bucket].delete(key)
    },
    simulateBrowserUpload(input) {
      const existing = buckets.staging.get(input.key)
      if (existing) throw new Error("CONDITIONAL_WRITE_FAILED")
      buckets.staging.set(input.key, {
        body: input.body,
        contentType: input.contentType,
        metadata: {
          intent: input.intentToken,
          "claimed-bytes": String(input.claimedByteSize),
        },
      })
    },
    bucket: (bucket) => buckets[bucket],
    reset() {
      buckets.staging.clear()
      buckets.quarantine.clear()
    },
  }
}

export type MemoryMediaQueue = MediaQueue & {
  jobs: MediaQueueJob[]
}

export function createMemoryMediaQueue(): MemoryMediaQueue {
  const jobs: MediaQueueJob[] = []
  return {
    jobs,
    async enqueue(job) {
      // BullMQ refuses a duplicate job id; mirror that so a double finalize is
      // visible here instead of silently producing two scans.
      if (jobs.some((existing) => existing.job_id === job.job_id)) {
        throw new Error("DUPLICATE_JOB")
      }
      jobs.push(job)
      return randomUUID()
    },
    async close() {
      /* nothing to close */
    },
  }
}
