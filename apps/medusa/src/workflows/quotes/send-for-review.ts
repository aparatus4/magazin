import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

import { QuoteStatusSchema, type QuoteStatus } from "@forma/contracts/quote"

import { resolveQuotes } from "../../lib/quotes/container"
import type {
  QuoteActor,
  QuoteEventRow,
  QuoteRow,
} from "../../modules/quotes/service"

export type SendForReviewWorkflowInput = {
  quote_id: string
  expected_status: QuoteStatus
  expected_aggregate_version: number
  actor: QuoteActor
  /** Customer-visible explanation for a manual review. */
  reason?: string | null
}

export type SendForReviewWorkflowOutput = {
  quote: QuoteRow
  event: QuoteEventRow
}

/**
 * A staff member routes a quote to human review (§9.7 item 2574).
 *
 * Used when an estimate exists but the studio wants to look at the model before
 * committing — an ambiguous shell, a scale the parser could not settle, or a
 * price that needs a decision. The transition table decides which edges exist;
 * the guard table decides who may take them (ops/admin for the review edge).
 */
const sendStep = createStep(
  "send-quote-for-review",
  async (
    input: SendForReviewWorkflowInput,
    { container },
  ): Promise<StepResponse<SendForReviewWorkflowOutput>> => {
    if (!QuoteStatusSchema.safeParse(input.expected_status).success) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "UNKNOWN_STATUS")
    }
    const result = await resolveQuotes(container).transitionQuote({
      id: input.quote_id,
      expected_status: input.expected_status,
      expected_aggregate_version: input.expected_aggregate_version,
      to_status: "review_required",
      actor: input.actor,
      reason: input.reason ?? null,
    })
    return new StepResponse(result)
  },
)

export const sendForReviewWorkflow = createWorkflow(
  "send-quote-for-review",
  (input: SendForReviewWorkflowInput) => {
    const result = sendStep(input)
    return new WorkflowResponse(result)
  },
)

export default sendForReviewWorkflow
