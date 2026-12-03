import { randomUUID } from "node:crypto"

import type { QuoteAnalysisJob } from "@forma/contracts/quote"

import type { QuoteAnalysisQueue } from "./queue"

/**
 * In-memory quote-analysis queue for the verification script.
 *
 * It records the exact payload the workflow published, which is what the
 * assertions care about: five identities, the right job id, one job per
 * attempt. It does not prove BullMQ itself — that gap is stated in the plan.
 */
export type MemoryQuoteAnalysisQueue = QuoteAnalysisQueue & {
  jobs: QuoteAnalysisJob[]
  reset(): void
}

export function createMemoryQuoteAnalysisQueue(): MemoryQuoteAnalysisQueue {
  const jobs: QuoteAnalysisJob[] = []

  return {
    jobs,
    async enqueue(job) {
      // BullMQ's `jobId` makes a repeat publish of the same id idempotent.
      if (!jobs.some((candidate) => candidate.job_id === job.job_id)) {
        jobs.push(job)
      }
      return job.job_id
    },
    async close() {
      // Nothing to close.
    },
    reset() {
      jobs.length = 0
    },
  }
}

/** A job id the verifier can predict when it needs to replay one. */
export function newJobId(): string {
  return randomUUID()
}
