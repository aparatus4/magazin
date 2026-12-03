import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

import { resolveQuotes } from "../../lib/quotes/container"
import {
  PRICING_RULES_NOT_APPROVED,
  quotePricingApproved,
} from "../../lib/quotes/pricing-gate"
import type { QuoteRow } from "../../modules/quotes/service"

export type CalculateEstimateWorkflowInput = {
  quote_id: string
}

export type CalculateEstimateWorkflowOutput = {
  priced: boolean
  reason: string | null
  quote: QuoteRow
}

/**
 * The estimate step (§9.7 items 2573/2574, D-40).
 *
 * Until the owner approves real rates and the build envelope, **nothing is
 * priced**: every valid file lands in `review_required` with a customer-visible
 * explanation, and staff price it by hand (2577). This is the plan's explicit
 * rule — an instant price computed from invented rates is exactly the sort of
 * fabricated claim the storefront is forbidden to make.
 *
 * When the first rules document is approved, item 2573 replaces the body of
 * this step with the real engine. The surrounding workflow and the state it
 * moves do not change.
 */
const calculateStep = createStep(
  "calculate-quote-estimate",
  async (
    input: CalculateEstimateWorkflowInput,
    { container },
  ): Promise<StepResponse<CalculateEstimateWorkflowOutput>> => {
    const service = resolveQuotes(container)
    let quote = await service.retrieveQuoteOrThrow(input.quote_id)

    // A rejected or already-decided quote has no estimate to calculate; this
    // is the branch a rejected parser result takes, and it is not an error.
    if (
      quote.status === "rejected" ||
      quote.status === "expired" ||
      quote.status === "cancelled" ||
      quote.status === "sent" ||
      quote.status === "accepted" ||
      quote.status === "converted"
    ) {
      return new StepResponse({
        priced: false,
        reason: "NOT_ESTIMABLE",
        quote,
      })
    }

    if (!quotePricingApproved()) {
      // Idempotent: a quote that already sits in review needs no second
      // transition, and a replayed analysis result must not bump the version.
      if (quote.status === "processing" || quote.status === "estimated") {
        const transitioned = await service.transitionQuote({
          id: quote.id,
          expected_status: quote.status,
          expected_aggregate_version: quote.aggregate_version,
          to_status: "review_required",
          actor: { kind: "system", id: "calculate-estimate", roles: [] },
          reason: PRICING_RULES_NOT_APPROVED,
        })
        quote = transitioned.quote
      } else if (quote.status !== "review_required") {
        throw new MedusaError(MedusaError.Types.CONFLICT, "QUOTE_NOT_ESTIMABLE")
      }

      return new StepResponse({
        priced: false,
        reason: PRICING_RULES_NOT_APPROVED,
        quote,
      })
    }

    // Rules exist but the engine that consumes them does not.
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "PRICING_ENGINE_NOT_BUILT",
    )
  },
)

export const calculateEstimateWorkflow = createWorkflow(
  "calculate-quote-estimate",
  (input: CalculateEstimateWorkflowInput) => {
    const result = calculateStep(input)
    return new WorkflowResponse(result)
  },
)

export default calculateEstimateWorkflow
