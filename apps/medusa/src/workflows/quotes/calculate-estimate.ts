import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"
import { resolveQuoteOptions, type QuoteCapabilities } from "@forma/contracts/quote"

import { readQuoteCapabilities } from "../../lib/quotes/capabilities"
import { resolveQuotes } from "../../lib/quotes/container"
import {
  PRICING_RULES_NOT_APPROVED,
  quotePricingApproved,
} from "../../lib/quotes/pricing-gate"
import {
  calculateQuotePrice,
  loadQuotePricingBook,
  resolveActiveRules,
} from "../../modules/quotes/pricing"
import type { QuoteRow } from "../../modules/quotes/service"

export type CalculateEstimateWorkflowInput = {
  quote_id: string
}

export type CalculateEstimateWorkflowOutput = {
  priced: boolean
  reason: string | null
  quote: QuoteRow
}

const SYSTEM_ACTOR = {
  kind: "system" as const,
  id: "calculate-estimate",
  roles: [] as [],
}

/**
 * The estimate step (§9.7 items 2577/2578, D-40).
 *
 * Until the owner approves real rates and the build envelope, **nothing is
 * priced**: every valid file lands in `review_required` with a customer-visible
 * explanation, and staff price it by hand. That is the plan's explicit rule —
 * an instant price computed from invented rates is exactly the sort of
 * fabricated claim the storefront is forbidden to make.
 *
 * When a valid price book is in force, this step is the only caller of the
 * engine: it re-reads the *current* analysis, honours the same capability
 * document the storefront rendered, and either records a snapshot
 * (`→ estimated`) or routes the reason to a person (`→ review_required`). Every
 * refusal is a code, never a guess: the engine's contract is that it declines
 * rather than approximates.
 */
const calculateStep = createStep(
  "calculate-quote-estimate",
  async (
    input: CalculateEstimateWorkflowInput,
    { container },
  ): Promise<StepResponse<CalculateEstimateWorkflowOutput>> => {
    const service = resolveQuotes(container)
    let quote = await service.retrieveQuoteOrThrow(input.quote_id)

    // A quote a human already decided has nothing to estimate: `sent` is a
    // published price, `review_required` is someone's queue, and the rest are
    // terminal. Only `processing` may be priced by the pipeline.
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

    if (quote.status === "estimated") {
      // A replayed analysis result must not price twice, and an existing
      // estimate is not silently replaced.
      return new StepResponse({
        priced: true,
        reason: "ALREADY_ESTIMATED",
        quote,
      })
    }

    if (quote.status === "review_required") {
      // Staff are already on it; the pipeline has no business re-deciding.
      return new StepResponse({
        priced: false,
        reason: "ALREADY_IN_REVIEW",
        quote,
      })
    }

    const routeToReview = async (
      reason: string,
    ): Promise<StepResponse<CalculateEstimateWorkflowOutput>> => {
      // Idempotent: a quote that already sits in review needs no second
      // transition, and a replayed analysis result must not bump the version.
      if (quote.status === "processing") {
        const transitioned = await service.transitionQuote({
          id: quote.id,
          expected_status: quote.status,
          expected_aggregate_version: quote.aggregate_version,
          to_status: "review_required",
          actor: SYSTEM_ACTOR,
          reason,
        })
        quote = transitioned.quote
      } else if (quote.status !== "review_required") {
        throw new MedusaError(MedusaError.Types.CONFLICT, "QUOTE_NOT_ESTIMABLE")
      }

      return new StepResponse({ priced: false, reason, quote })
    }

    if (!quotePricingApproved()) {
      return routeToReview(PRICING_RULES_NOT_APPROVED)
    }

    // Past this line a book is configured, so every failure below is "a person
    // must look at this", not "the engine guessed".

    const book = loadQuotePricingBook()
    if (!book.ok) return routeToReview(book.code)

    const rules = resolveActiveRules(book.book, new Date())
    if (!rules) return routeToReview("PRICING_RULES_NOT_EFFECTIVE")

    let capabilities: QuoteCapabilities
    try {
      capabilities = readQuoteCapabilities()
    } catch {
      // The capability document is what the customer's form was rendered
      // from; without it nothing about this selection can be honoured.
      return routeToReview("CAPABILITIES_NOT_CONFIGURED")
    }

    const analysis = await service.retrieveLatestAnalysis(quote.id)
    if (!analysis || analysis.spec_revision !== quote.spec_revision) {
      // Pricing a model nobody measured — or a superseded revision — is how a
      // customer pays for a file the studio no longer has.
      return routeToReview("ANALYSIS_NOT_CURRENT")
    }
    if (analysis.analysis_state !== "valid") {
      // Ambiguous geometry is a person's call, never a price (§9.7 item 2578).
      // The parse already routed this one; this is the belt to that brace.
      return routeToReview("GEOMETRY_REVIEW_REQUIRED")
    }

    const resolution = resolveQuoteOptions(
      {
        process_key: quote.process_key,
        material_key: quote.material_key,
        finish_key: quote.finish_key,
        infill_percent: quote.infill_percent ?? undefined,
        layer_height_mm: quote.layer_height_mm ?? undefined,
      },
      capabilities,
    )
    if (!resolution.ok) return routeToReview(resolution.code)

    const bounds =
      analysis.bounds_x_mm !== null &&
      analysis.bounds_y_mm !== null &&
      analysis.bounds_z_mm !== null
        ? {
            x: analysis.bounds_x_mm,
            y: analysis.bounds_y_mm,
            z: analysis.bounds_z_mm,
          }
        : null

    const price = calculateQuotePrice(
      {
        currency_code: quote.currency_code,
        quantity: quote.quantity,
        process: resolution.process,
        material_key: quote.material_key,
        infill_percent: quote.infill_percent,
        layer_height_mm: quote.layer_height_mm,
        volume_mm3: analysis.volume_mm3 ?? 0,
        bounds_mm: bounds,
      },
      rules,
    )
    if (!price.ok) return routeToReview(price.code)

    const recorded = await service.recordEstimate({
      quote_id: quote.id,
      snapshot: price.snapshot,
      expected_aggregate_version: quote.aggregate_version,
    })

    return new StepResponse({
      priced: true,
      reason: null,
      quote: recorded.quote,
    })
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
