import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

import { AcceptQuoteSchema } from "@forma/contracts/quote"

import { resolveQuotes } from "../../lib/quotes/container"
import type {
  QuoteActor,
  QuoteEventRow,
  QuoteRow,
} from "../../modules/quotes/service"

export type AcceptQuoteWorkflowInput = {
  quote_id: string
  actor: QuoteActor
  request: unknown
}

export type AcceptQuoteWorkflowOutput = {
  quote: QuoteRow
  event: QuoteEventRow
}

/**
 * The customer's one acceptance (§9.7 item 2575).
 *
 * The body is the exact revision and digest they were shown, not "yes": the
 * module compares owner, `sent` status, expiry, `aggregate_version`,
 * `spec_revision` and the snapshot digest before the CAS. A price that moved
 * underneath the page answers `PRICE_DRIFT` and needs a new acceptance.
 */
const acceptStep = createStep(
  "accept-quote",
  async (
    input: AcceptQuoteWorkflowInput,
    { container },
  ): Promise<StepResponse<AcceptQuoteWorkflowOutput>> => {
    const parsed = AcceptQuoteSchema.safeParse(input.request)
    if (!parsed.success) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `INVALID_ACCEPTANCE: ${parsed.error.issues
          .map((issue) => `${issue.path.join(".")} ${issue.message}`)
          .join("; ")}`,
      )
    }

    const result = await resolveQuotes(container).acceptQuote({
      quote_id: input.quote_id,
      actor: input.actor,
      expected_aggregate_version: parsed.data.expected_aggregate_version,
      accepted_spec_revision: parsed.data.accepted_spec_revision,
      snapshot_sha256: parsed.data.snapshot_sha256,
    })

    return new StepResponse(result)
  },
)

export const acceptQuoteWorkflow = createWorkflow(
  "accept-quote",
  (input: AcceptQuoteWorkflowInput) => {
    const result = acceptStep(input)
    return new WorkflowResponse(result)
  },
)

export default acceptQuoteWorkflow
