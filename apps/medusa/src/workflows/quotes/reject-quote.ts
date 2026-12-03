import {
  StepResponse,
  createStep,
  createWorkflow,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { emitEventStep } from "@medusajs/medusa/core-flows"

import type { QuoteStatus } from "@forma/contracts/quote"

import { resolveQuotes } from "../../lib/quotes/container"
import { QUOTE_NOTIFICATION_EVENT } from "../../lib/quotes/notifications/policy"
import type {
  QuoteActor,
  QuoteEventRow,
  QuoteRow,
} from "../../modules/quotes/service"

export type RejectQuoteWorkflowInput = {
  quote_id: string
  expected_status: QuoteStatus
  expected_aggregate_version: number
  actor: QuoteActor
  /** Customer-visible reason; the module refuses a silent refusal at the route. */
  reason: string
  private_note?: string | null
}

export type RejectQuoteWorkflowOutput = {
  quote: QuoteRow
  event: QuoteEventRow
}

/**
 * A staff rejection, with its email (§9.7 items 2574/2578).
 *
 * The transition keeps the CAS and the guard table in charge; this workflow
 * exists so the "we cannot print this" email is emitted *after* the change
 * commits, exactly like the other quote moments, instead of from a route where
 * a failed send could look like a failed rejection.
 */
const rejectStep = createStep(
  "reject-quote",
  async (
    input: RejectQuoteWorkflowInput,
    { container },
  ): Promise<StepResponse<RejectQuoteWorkflowOutput>> => {
    const result = await resolveQuotes(container).transitionQuote({
      id: input.quote_id,
      expected_status: input.expected_status,
      expected_aggregate_version: input.expected_aggregate_version,
      to_status: "rejected",
      actor: input.actor,
      reason: input.reason,
      private_note: input.private_note ?? null,
    })
    return new StepResponse(result)
  },
)

export const rejectQuoteWorkflow = createWorkflow(
  "reject-quote",
  (input: RejectQuoteWorkflowInput) => {
    const result = rejectStep(input)

    const notification = transform({ result }, ({ result }) => ({
      quote_id: result.quote.id,
      moment: "rejected",
      revision: result.quote.aggregate_version,
    }))
    emitEventStep({ eventName: QUOTE_NOTIFICATION_EVENT, data: notification })

    return new WorkflowResponse(result)
  },
)

export default rejectQuoteWorkflow
