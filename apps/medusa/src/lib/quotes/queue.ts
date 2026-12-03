import { Queue } from "bullmq"
import { Redis } from "ioredis"
import type { MedusaContainer } from "@medusajs/framework/types"

import {
  QUOTE_ANALYSIS_JOB_NAME,
  QUOTE_ANALYSIS_QUEUE_NAME,
  type QuoteAnalysisJob,
} from "@forma/contracts/quote"

import { readPrivateMediaConfig } from "../media"

/**
 * Publish side of the mesh-analysis queue (§9.7 items 2566/2567).
 *
 * One job per attempt, and `jobId === job.job_id` is the idempotency: a
 * re-published job after an uncertain acknowledgement lands on the same BullMQ
 * entry rather than becoming a fourth attempt. `attempts: 1` because the retry
 * budget belongs to `parse_attempt_count`, which only the enqueue workflow
 * increments.
 */

export interface QuoteAnalysisQueue {
  enqueue(job: QuoteAnalysisJob): Promise<string>
  close(): Promise<void>
}

export const QUOTE_ANALYSIS_QUEUE_KEY = "formaQuoteAnalysisQueue"

/**
 * Injection seam for the verification script, the same shape the media
 * pipeline uses: the Medusa container cannot register a value, so a module
 * variable carries the double and no request path ever sets it.
 */
let injectedQueue: QuoteAnalysisQueue | null = null

export function injectQuoteAnalysisQueue(queue: QuoteAnalysisQueue | null): void {
  injectedQueue = queue
}

export function createBullQuoteAnalysisQueue(input: {
  redisUrl: string
  queueName?: string
}): QuoteAnalysisQueue {
  const connection = new Redis(input.redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  })
  const queue = new Queue(input.queueName ?? QUOTE_ANALYSIS_QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: 1,
      removeOnComplete: { age: 3600, count: 1000 },
      removeOnFail: { age: 24 * 3600, count: 500 },
    },
  })

  return {
    async enqueue(job) {
      const added = await queue.add(QUOTE_ANALYSIS_JOB_NAME, job, { jobId: job.job_id })
      return String(added.id)
    },
    async close() {
      await queue.close()
      await connection.quit()
    },
  }
}

/**
 * Resolve the queue from the container first — the verification seam — and fall
 * back to the same private-media Redis configuration the pipeline already
 * requires. No new environment: a quote analysis and a photograph scan are two
 * consumers of one worker host.
 */
export function resolveQuoteAnalysisQueue(
  container: MedusaContainer,
): QuoteAnalysisQueue {
  if (injectedQueue) return injectedQueue

  try {
    const injected = container.resolve(QUOTE_ANALYSIS_QUEUE_KEY, {
      allowUnregistered: true,
    }) as QuoteAnalysisQueue | undefined
    if (injected) return injected
  } catch {
    // Fall through to the configured queue.
  }

  const config = readPrivateMediaConfig()
  return createBullQuoteAnalysisQueue({
    redisUrl: config.redisUrl,
    queueName: QUOTE_ANALYSIS_QUEUE_NAME,
  })
}
