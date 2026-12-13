import { Queue } from "bullmq"
import { Redis } from "ioredis"

import { MEDIA_QUEUE_JOB_NAME, type MediaQueueJob } from "@forma/contracts/commission"

/**
 * Publish side of the private-media queue (§8.7.3 B).
 *
 * BullMQ defaults are overridden on purpose: `attempts: 1` because the retry
 * budget belongs to Medusa's `finalize_attempt_count`, and completed jobs are
 * trimmed by age rather than kept forever — a job payload names an asset and a
 * key, which is exactly the kind of record that should not accumulate.
 */

export const DEFAULT_MEDIA_QUEUE_NAME = "forma-private-media-quarantine"

export interface MediaQueue {
  enqueue(job: MediaQueueJob): Promise<string>
  close(): Promise<void>
}

export function createBullMediaQueue(input: { redisUrl: string; queueName?: string }): MediaQueue {
  const connection = new Redis(input.redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
  })
  const queue = new Queue(input.queueName ?? DEFAULT_MEDIA_QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: 1,
      removeOnComplete: { age: 3600, count: 1000 },
      removeOnFail: { age: 24 * 3600, count: 500 },
    },
  })

  return {
    async enqueue(job) {
      const added = await queue.add(MEDIA_QUEUE_JOB_NAME, job, { jobId: job.job_id })
      return String(added.id)
    },
    async close() {
      await queue.close()
      await connection.quit()
    },
  }
}
