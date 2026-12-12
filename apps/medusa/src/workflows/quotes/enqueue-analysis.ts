import { randomUUID } from "node:crypto"

import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

import {
  QuoteAnalysisJobSchema,
  type QuoteAnalysisJob,
} from "@forma/contracts/quote"

import { resolveQuotes } from "../../lib/quotes/container"
import { resolveQuoteAnalysisQueue } from "../../lib/quotes/queue"
import type {
  QuoteAssetRow,
  QuoteRow,
} from "../../modules/quotes/service"

export type EnqueueAnalysisWorkflowInput = {
  quote_id: string
  asset_id: string
  /**
   * Present only to replay an uncertain publish: the same id must reach the
   * same BullMQ entry. A fresh attempt omits it and the workflow mints one.
   */
  job_id?: string
}

export type EnqueueAnalysisWorkflowOutput = {
  enqueued: boolean
  job_id: string
  asset: QuoteAssetRow
  quote: QuoteRow
}

const prepareJobStep = createStep(
  "prepare-quote-analysis-job",
  async (input: EnqueueAnalysisWorkflowInput, { container }) => {
    const service = resolveQuotes(container)
    const asset = await service.retrieveAssetOrThrow(input.asset_id)
    if (asset.quote_id !== input.quote_id) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, "ASSET_NOT_FOUND")
    }
    if (!asset.sha256) {
      throw new MedusaError(MedusaError.Types.CONFLICT, "ASSET_HASH_MISSING")
    }
    // The supervisor reads the quarantined object directly (D-52). A row
    // without a key has not been finalized, so there is nothing to parse.
    if (!asset.quarantine_key) {
      throw new MedusaError(MedusaError.Types.CONFLICT, "ASSET_INTENT_INCOMPLETE")
    }

    // The trusted hash and revision come from the row, never the caller: the
    // queue payload can only describe bytes Medusa already measured.
    const job: QuoteAnalysisJob = QuoteAnalysisJobSchema.parse({
      job_id: input.job_id ?? randomUUID(),
      asset_id: asset.id,
      quote_id: asset.quote_id,
      spec_revision: asset.spec_revision,
      sha256: asset.sha256,
      object_key: asset.quarantine_key,
    } satisfies QuoteAnalysisJob)

    return new StepResponse(job)
  },
)

const allocateAndPublishStep = createStep(
  "enqueue-quote-analysis",
  async (
    job: QuoteAnalysisJob,
    { container },
  ): Promise<StepResponse<EnqueueAnalysisWorkflowOutput>> => {
    const service = resolveQuotes(container)

    // Resolve (and therefore validate) the publisher before the counter moves:
    // a bad Redis configuration must not cost the asset one of its three
    // attempts. The queue object is created here either way; an injected
    // double makes this free in the verifier.
    const queue = resolveQuoteAnalysisQueue(container)

    // The attempt counter is incremented by this method and nowhere else; a
    // fourth attempt is refused and the quote goes terminal (§9.7 item 2566).
    const allocation = await service.allocateAnalysisAttempt({
      asset_id: job.asset_id,
      quote_id: job.quote_id,
      job_id: job.job_id,
      spec_revision: job.spec_revision,
      sha256: job.sha256,
    })

    if (!allocation.enqueued) {
      return new StepResponse({
        enqueued: false,
        job_id: job.job_id,
        asset: allocation.asset,
        quote: allocation.quote,
      })
    }

    // Publishing after the allocation: an uncertain acknowledgement is
    // recoverable by re-running with the same job id (idempotent jobId), while
    // publishing first would allow a job with no attempt row.
    await queue.enqueue(job)

    return new StepResponse({
      enqueued: true,
      job_id: job.job_id,
      asset: allocation.asset,
      quote: allocation.quote,
    })
  },
)

export const enqueueAnalysisWorkflow = createWorkflow(
  "enqueue-quote-analysis",
  (input: EnqueueAnalysisWorkflowInput) => {
    const job = prepareJobStep(input)
    const result = allocateAndPublishStep(job)
    return new WorkflowResponse(result)
  },
)

export default enqueueAnalysisWorkflow
