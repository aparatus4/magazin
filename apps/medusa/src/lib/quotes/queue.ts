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

export class QuoteQueueConfigError extends Error {
  readonly code: string

  constructor(code: string) {
    super(code)
    this.name = "QuoteQueueConfigError"
    this.code = code
  }
}

/**
 * Which Redis the parse queue lives on (D-53).
 *
 * One variable name on both sides: the worker reads `QUOTE_REDIS_URL`, so the
 * producer reads the same one and no split can be configured on one end only.
 * Without it the media queue's instance is used, which is what a single-box
 * deployment already has, and what a split deployment overrides.
 *
 * Validated here rather than at the Redis client so a bad value fails before
 * `allocateAnalysisAttempt` spends an attempt on a job nobody can publish; the
 * message names the rule and never the value.
 */
export function resolveQuoteAnalysisQueueUrl(input: {
  source: NodeJS.ProcessEnv
  mediaRedisUrl: string
}): string {
  const dedicated = input.source.QUOTE_REDIS_URL?.trim()
  const url = dedicated && dedicated.length > 0 ? dedicated : input.mediaRedisUrl

  if (!/^rediss?:\/\/[^\s/]/.test(url)) {
    throw new QuoteQueueConfigError("QUOTE_QUEUE_REDIS_INVALID")
  }
  if (input.source.NODE_ENV === "production" && !url.startsWith("rediss://")) {
    // The payload carries the quarantine object key (D-52).
    throw new QuoteQueueConfigError("QUOTE_QUEUE_REDIS_INSECURE")
  }
  return url
}

/**
 * Resolve the queue from the container first — the verification seam — and fall
 * back to the configured Redis.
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

  return createBullQuoteAnalysisQueue({
    redisUrl: resolveQuoteAnalysisQueueUrl({
      source: process.env,
      mediaRedisUrl: readPrivateMediaConfig().redisUrl,
    }),
    queueName: QUOTE_ANALYSIS_QUEUE_NAME,
  })
}
