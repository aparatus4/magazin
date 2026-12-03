import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

import { QuoteAnalysisFailureSchema } from "@forma/contracts/quote"

import { resolveQuotes } from "../../lib/quotes/container"
import type { QuoteAssetRow, QuoteRow } from "../../modules/quotes/service"
import { enqueueAnalysisWorkflow } from "./enqueue-analysis"

export type RecordAnalysisFailureWorkflowInput = {
  /** The supervisor's signed report, unvalidated until this step. */
  failure: unknown
}

export type RecordAnalysisFailureWorkflowOutput = {
  terminal: boolean
  requeued: boolean
  asset: QuoteAssetRow
  quote: QuoteRow
}

/**
 * A parser attempt failed (§9.7 items 2566/2593).
 *
 * The failure vocabulary is the fixed four-code enum from the contract — no
 * paths, stacks or prose. Under the third attempt the asset returns to
 * `retryable_error` and a fresh job is enqueued; the third failure writes the
 * terminal `rejected` state with `retry_exhausted`, and no fourth job exists.
 *
 * The new job is published after the state write; a queue outage leaves the
 * asset retryable, which is the state another enqueue can resume from without
 * re-uploading or re-measuring anything.
 */
const recordFailureStep = createStep(
  "record-quote-analysis-failure",
  async (
    input: RecordAnalysisFailureWorkflowInput,
    { container },
  ): Promise<StepResponse<RecordAnalysisFailureWorkflowOutput>> => {
    const parsed = QuoteAnalysisFailureSchema.safeParse(input.failure)
    if (!parsed.success) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `INVALID_ANALYSIS_FAILURE: ${parsed.error.issues
          .map((issue) => `${issue.path.join(".")} ${issue.message}`)
          .join("; ")}`,
      )
    }
    const failure = parsed.data

    const service = resolveQuotes(container)
    const asset = await service.retrieveAssetOrThrow(failure.asset_id)

    const recorded = await service.recordAnalysisFailure({
      asset_id: asset.id,
      quote_id: asset.quote_id,
      job_id: failure.job_id,
      spec_revision: failure.spec_revision,
      failure_code: failure.failure_code,
    })

    let requeued = false
    if (!recorded.terminal) {
      try {
        const { result } = await enqueueAnalysisWorkflow(container).run({
          input: { quote_id: asset.quote_id, asset_id: asset.id },
          throwOnError: false,
        })
        requeued = result?.enqueued ?? false
      } catch {
        requeued = false
      }
    }

    return new StepResponse({
      terminal: recorded.terminal,
      requeued,
      asset: recorded.asset,
      quote: recorded.quote,
    })
  },
)

export const recordAnalysisFailureWorkflow = createWorkflow(
  "record-quote-analysis-failure",
  (input: RecordAnalysisFailureWorkflowInput) => {
    const result = recordFailureStep(input)
    return new WorkflowResponse(result)
  },
)

export default recordAnalysisFailureWorkflow
