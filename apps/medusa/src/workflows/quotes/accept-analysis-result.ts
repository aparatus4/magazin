import {
  StepResponse,
  createStep,
  createWorkflow,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"
import { emitEventStep } from "@medusajs/medusa/core-flows"

import { MeshAnalysisResultSchema } from "@forma/contracts/mesh-analysis"

import { resolveQuotes } from "../../lib/quotes/container"
import type {
  QuoteAnalysisRow,
  QuoteRow,
} from "../../modules/quotes/service"
import { calculateEstimateWorkflow } from "./calculate-estimate"
import { QUOTE_NOTIFICATION_EVENT } from "../../lib/quotes/notifications/policy"

export type AcceptAnalysisResultWorkflowInput = {
  /** The worker's signed document, unvalidated until this step. */
  result: unknown
}

export type AcceptAnalysisResultWorkflowOutput = {
  analysis: QuoteAnalysisRow
  quote: QuoteRow
  replayed: boolean
  priced: boolean
  reason: string | null
}

/**
 * One validated parser result becomes a `QuoteAnalysis` row and moves the
 * aggregate (§9.7 items 2571/2590).
 *
 * The evidence must match the row it claims to describe — job, asset, revision
 * and the server-measured hash — and a replay of the same job answers the
 * stored row instead of appending. A rejected result carries a code and no
 * geometry: the module writes nulls and the projection emits no bounds, so a
 * screen can never show a measured-looking 0 mm model.
 */
const persistStep = createStep(
  "persist-quote-analysis-result",
  async (
    input: AcceptAnalysisResultWorkflowInput,
    { container },
  ): Promise<StepResponse<AcceptAnalysisResultWorkflowOutput>> => {
    const parsed = MeshAnalysisResultSchema.safeParse(input.result)
    if (!parsed.success) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `INVALID_ANALYSIS_RESULT: ${parsed.error.issues
          .map((issue) => `${issue.path.join(".")} ${issue.message}`)
          .join("; ")}`,
      )
    }
    const result = parsed.data

    const service = resolveQuotes(container)
    const persisted = await service.persistAnalysisResult({
      result:
        result.result === "rejected"
          ? {
              job_id: result.job_id,
              asset_id: result.asset_id,
              spec_revision: result.spec_revision,
              input_sha256: result.input_sha256,
              parser_version: result.parser_version,
              schema_version: result.schema_version,
              result: "rejected",
              rejection_reason: result.reason,
            }
          : {
              job_id: result.job_id,
              asset_id: result.asset_id,
              spec_revision: result.spec_revision,
              input_sha256: result.input_sha256,
              parser_version: result.parser_version,
              schema_version: result.schema_version,
              result: result.result,
              unit: result.unit,
              bounds_mm: result.bounds_mm,
              volume_mm3: result.volume_mm3,
              vertex_count: result.vertex_count,
              triangle_count: result.triangle_count,
              component_count: result.component_count,
              watertight: result.watertight,
              manifold: result.manifold,
              review_reasons: result.reasons,
            },
      /**
       * The landing status, which is the caller's routing decision — except for
       * a clean parse, which now belongs to the estimate step (§9.7 item 2577):
       * `valid` leaves the quote in `processing` so the engine is the single
       * writer of the next status, and a human only ever sees a quote the
       * pipeline could not price.
       */
      to_status:
        result.result === "rejected"
          ? "rejected"
          : result.result === "review_required"
            ? "review_required"
            : undefined,
    })

    return new StepResponse({
      analysis: persisted.analysis,
      quote: persisted.quote,
      replayed: persisted.replayed,
      priced: false,
      reason: null,
    })
  },
)

export const acceptAnalysisResultWorkflow = createWorkflow(
  "accept-quote-analysis-result",
  (input: AcceptAnalysisResultWorkflowInput) => {
    const persisted = persistStep(input)

    // A rejected file has no estimate to calculate; a valid one asks the
    // estimate step, which routes to manual review while rates are unapproved.
    const estimate = calculateEstimateWorkflow.runAsStep({
      input: { quote_id: persisted.quote.id },
    })

    // One email per analysis outcome, emitted after the workflow commits:
    // a valid file moves to pricing, a review-required one needs a person, and
    // a rejected one is the terminal refusal the customer must read. A replay
    // carries the same revision, so the notification key deduplicates it.
    const notification = transform({ persisted }, ({ persisted }) => ({
      quote_id: persisted.quote.id,
      moment:
        persisted.analysis.analysis_state === "valid"
          ? "analysis_ready"
          : persisted.analysis.analysis_state === "review_required"
            ? "manual_review"
            : "rejected",
      revision: persisted.quote.aggregate_version,
    }))
    emitEventStep({ eventName: QUOTE_NOTIFICATION_EVENT, data: notification })

    return new WorkflowResponse({ persisted, estimate })
  },
)

export default acceptAnalysisResultWorkflow
