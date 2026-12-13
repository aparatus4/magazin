import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"

import { resolveQuotes } from "../../lib/quotes/container"

export type ExpireQuoteWorkflowInput = {
  /** Offers whose `expires_at` is at or before this instant expire. */
  cutoff: string | Date
}

export type ExpireQuoteWorkflowOutput = {
  expired: number
  quote_ids: string[]
}

const expireStep = createStep(
  "expire-quotes",
  async (
    input: ExpireQuoteWorkflowInput,
    { container },
  ): Promise<StepResponse<ExpireQuoteWorkflowOutput>> => {
    const cutoff = input.cutoff instanceof Date ? input.cutoff : new Date(input.cutoff)
    if (Number.isNaN(cutoff.getTime())) {
      throw new Error("INVALID_CUTOFF cutoff")
    }

    // Only `sent` quotes expire: a draft was never an offer, and every other
    // status is either in progress or already terminal. The module CASes each
    // row, so a customer accepting at the same moment wins.
    const expired = await resolveQuotes(container).expireQuotesBefore(cutoff)

    return new StepResponse({
      expired: expired.length,
      quote_ids: expired.map((quote) => quote.id),
    })
  },
)

export const expireQuoteWorkflow = createWorkflow(
  "expire-quotes",
  (input: ExpireQuoteWorkflowInput) => {
    const result = expireStep(input)
    return new WorkflowResponse(result)
  },
)

export default expireQuoteWorkflow
