import {
  StepResponse,
  createStep,
  createWorkflow,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"
import { emitEventStep } from "@medusajs/medusa/core-flows"

import {
  QuotePriceSnapshotSchema,
  type QuotePriceSnapshot,
} from "@forma/contracts/quote"

import { resolveQuotes } from "../../lib/quotes/container"
import type { QuoteActor, QuoteRow } from "../../modules/quotes/service"
import { QUOTE_NOTIFICATION_EVENT } from "../../lib/quotes/notifications/policy"

export type StaffReviseQuoteWorkflowInput = {
  quote_id: string
  actor: QuoteActor
  /** The exact server-side snapshot the customer will be allowed to accept. */
  snapshot: QuotePriceSnapshot
  /** ISO instant the offer stops being acceptable. */
  expires_at: string
  expected_aggregate_version: number
  /** Customer-visible note recorded with the price event. */
  message?: string | null
  /** Staff-only note on the same event; never shown to the customer. */
  private_note?: string | null
}

export type StaffReviseQuoteWorkflowOutput = {
  quote: QuoteRow
  snapshot_sha256: string
}

/**
 * Staff price a quote and send it (§9.7 items 2575/2577/2592).
 *
 * The snapshot is validated as a strict contract before it is stored, its
 * digest is computed here, and `spec_revision` moves with it: the customer's
 * accept call echoes both the revision and the digest, so a price edited after
 * they saw it cannot be accepted by a stale button.
 *
 * The engine that *computes* a snapshot is item 2573. Until it exists every
 * quote stops in `review_required` and this is the path that prices it — with
 * numbers a person entered, never a client-supplied unit price.
 */
const reviseStep = createStep(
  "staff-revise-quote",
  async (
    input: StaffReviseQuoteWorkflowInput,
    { container },
  ): Promise<StepResponse<StaffReviseQuoteWorkflowOutput>> => {
    const parsed = QuotePriceSnapshotSchema.safeParse(input.snapshot)
    if (!parsed.success) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `INVALID_PRICE_SNAPSHOT: ${parsed.error.issues
          .map((issue) => `${issue.path.join(".")} ${issue.message}`)
          .join("; ")}`,
      )
    }

    const expiresAt = new Date(input.expires_at)
    if (Number.isNaN(expiresAt.getTime())) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "INVALID_EXPIRY")
    }

    const result = await resolveQuotes(container).applyQuotePrice({
      quote_id: input.quote_id,
      actor: input.actor,
      snapshot: parsed.data,
      expires_at: expiresAt,
      expected_aggregate_version: input.expected_aggregate_version,
      message: input.message ?? null,
      private_note: input.private_note ?? null,
    })

    return new StepResponse(result)
  },
)

export const staffReviseQuoteWorkflow = createWorkflow(
  "staff-revise-quote",
  (input: StaffReviseQuoteWorkflowInput) => {
    const result = reviseStep(input)

    // "Your estimate is ready" — emitted after commit, deduplicated by revision.
    const notification = transform({ result }, ({ result }) => ({
      quote_id: result.quote.id,
      moment: "quote_sent",
      revision: result.quote.aggregate_version,
    }))
    emitEventStep({ eventName: QUOTE_NOTIFICATION_EVENT, data: notification })

    return new WorkflowResponse(result)
  },
)

export default staffReviseQuoteWorkflow
