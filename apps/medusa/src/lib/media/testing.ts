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
  /** Every preview PUT signature the workflow minted, in order. */
  signedQuarantinePuts: Array<{
    key: string
    contentType: string
    expiresInSeconds: number
  }>
  /** Simulates the browser's presigned PUT landing in staging. */
  simulateBrowserUpload(input: {
    key: string
    body: Buffer
    contentType: string
    intentToken: string
    claimedByteSize: number
  }): void
  /**
   * Simulates a versioned bucket: the current object is archived and a fresh
   * copy replaces it, exactly like a second PUT under versioning. `remove` then
   * behaves like a delete marker (hidden but recoverable); `purge` does not.
   */
  simulateVersion(bucket: MediaBucket, key: string): void
  /** Current object plus archived versions — what a bucket would still hold. */
  versionCount(bucket: MediaBucket, key: string): number
  bucket(bucket: MediaBucket): Map<string, StoredObject>
  reset(): void
}

export function createMemoryMediaStorage(): MemoryMediaStorage {
  const buckets: Record<MediaBucket, Map<string, StoredObject>> = {
    staging: new Map(),
    quarantine: new Map(),
  }
  // Older versions, keyed by object key. `head`/`read`/`list` never see them.
  const archive: Record<MediaBucket, Map<string, StoredObject[]>> = {
    staging: new Map(),
    quarantine: new Map(),
  }

  const toHead = (object: StoredObject | undefined): MediaObjectHead | null =>
    object
      ? { byteSize: object.body.byteLength, contentType: object.contentType, metadata: object.metadata }
      : null

  const signedQuarantinePuts: MemoryMediaStorage["signedQuarantinePuts"] = []

  return {
    signedQuarantinePuts,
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
    async signQuarantinePut(input) {
      signedQuarantinePuts.push({
        key: input.key,
        contentType: input.contentType,
        expiresInSeconds: input.expiresInSeconds,
      })
      const expiresAt = new Date(Date.now() + input.expiresInSeconds * 1000)
      return {
        // Deterministic and obviously non-live: a verifier asserts the worker
        // was handed a URL for *this* key, not that R2 ever signed one.
        url: `mem://quarantine/${input.key}?X-Amz-Signature=memory`,
        headers: {
          "content-type": input.contentType,
          "if-none-match": "*",
        },
        expiresAt,
      }
    },
    async head(bucket, key) {
      return toHead(buckets[bucket].get(key))
    },
    async list(bucket, { prefix, limit = 5000 } = {}) {
      const objects: { key: string; byteSize: number }[] = []
      for (const [key, object] of buckets[bucket]) {
        if (prefix && !key.startsWith(prefix)) continue
        objects.push({ key, byteSize: object.body.byteLength })
        if (objects.length >= limit) break
      }
      return objects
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
      const current = buckets[bucket].get(key)
      if (current) {
        // A versioned bucket keeps the bytes behind a delete marker.
        const versions = archive[bucket].get(key) ?? []
        versions.push(current)
        archive[bucket].set(key, versions)
      }
      buckets[bucket].delete(key)
    },
    async purge(bucket, key) {
      const current = buckets[bucket].get(key)
      const versions = archive[bucket].get(key) ?? []
      const removed = versions.length + (current ? 1 : 0)
      archive[bucket].delete(key)
      buckets[bucket].delete(key)
      return removed
    },
    simulateVersion(bucket, key) {
      const current = buckets[bucket].get(key)
      if (!current) throw new Error("OBJECT_MISSING")
      const versions = archive[bucket].get(key) ?? []
      versions.push(current)
      archive[bucket].set(key, versions)
      buckets[bucket].set(key, {
        body: Buffer.from(current.body),
        contentType: current.contentType,
        metadata: { ...current.metadata },
      })
    },
    versionCount(bucket, key) {
      return (archive[bucket].get(key)?.length ?? 0) + (buckets[bucket].has(key) ? 1 : 0)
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
      archive.staging.clear()
      archive.quarantine.clear()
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
