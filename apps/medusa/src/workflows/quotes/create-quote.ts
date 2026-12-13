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
  CreateQuoteInputSchema,
  resolveQuoteOptions,
  type CreateQuoteInput,
} from "@forma/contracts/quote"

import { resolveQuotes } from "../../lib/quotes/container"
import { readQuoteCapabilities } from "../../lib/quotes/capabilities"
import {
  createQuoteCustomerLink,
  dismissQuoteCustomerLink,
} from "../../lib/quotes/links"
import type { QuoteActor, QuoteRow } from "../../modules/quotes/service"
import { QUOTE_NOTIFICATION_EVENT } from "../../lib/quotes/notifications/policy"

export type CreateQuoteWorkflowInput = CreateQuoteInput & {
  /** Derived from `req.auth_context.actor_id`; never accepted from the body. */
  owner_customer_id: string
  actor: QuoteActor
  /** Client retry key; a replay returns the draft it already created. */
  idempotency_key?: string | null
}

export type CreateQuoteWorkflowOutput = {
  quote: QuoteRow
  capability_codes: {
    process_key: string
    material_key: string
    finish_key: string
  }
}

const validateQuoteStep = createStep(
  "validate-quote-selection",
  async (input: CreateQuoteWorkflowInput) => {
    if (!input.owner_customer_id) {
      throw new MedusaError(
        MedusaError.Types.UNAUTHORIZED,
        "A signed-in customer is required to start a quote",
      )
    }
    if (input.actor.kind !== "customer" || input.actor.id !== input.owner_customer_id) {
      throw new MedusaError(
        MedusaError.Types.UNAUTHORIZED,
        "QUOTE_OWNER_MISMATCH",
      )
    }

    const parsed = CreateQuoteInputSchema.safeParse({
      process_key: input.process_key,
      material_key: input.material_key,
      finish_key: input.finish_key,
      quantity: input.quantity,
      infill_percent: input.infill_percent,
      layer_height_mm: input.layer_height_mm,
      customer_notes: input.customer_notes,
    })
    if (!parsed.success) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `INVALID_QUOTE_SELECTION: ${parsed.error.issues
          .map((issue) => `${issue.path.join(".")} ${issue.message}`)
          .join("; ")}`,
      )
    }

    // The capability document is the option-key authority (§9.7 item 2555,
    // D-46). A refusal is coded per slot and never names what exists.
    const resolution = resolveQuoteOptions(parsed.data, readQuoteCapabilities())
    if (!resolution.ok) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, resolution.code)
    }

    return new StepResponse(parsed.data)
  },
)

const createQuoteStep = createStep(
  "create-quote",
  async (input: CreateQuoteWorkflowInput, { container }) => {
    const service = resolveQuotes(container)

    const quote = await service.createQuote({
      owner_customer_id: input.owner_customer_id,
      process_key: input.process_key,
      material_key: input.material_key,
      finish_key: input.finish_key,
      quantity: input.quantity,
      infill_percent: input.infill_percent ?? null,
      layer_height_mm: input.layer_height_mm ?? null,
      customer_notes: input.customer_notes ?? null,
      // The launch currency is fixed (§2.1 D-11); the server sets it.
      currency_code: "ron",
      idempotency_key: input.idempotency_key ?? null,
    })

    // The authorization association is written with the brief, so a customer
    // read can require the link to agree with `owner_customer_id` instead of
    // trusting the index alone (§8.7.3 G2).
    await createQuoteCustomerLink(container, quote.id, quote.owner_customer_id)

    return new StepResponse(
      {
        quote,
        capability_codes: {
          process_key: quote.process_key,
          material_key: quote.material_key,
          finish_key: quote.finish_key,
        },
      } satisfies CreateQuoteWorkflowOutput,
      { quoteId: quote.id, customerId: quote.owner_customer_id },
    )
  },
  async (compensation, { container }) => {
    if (!compensation?.quoteId) return
    await dismissQuoteCustomerLink(
      container,
      compensation.quoteId,
      compensation.customerId,
    )
    // A draft that failed later in the workflow has no financial record; the
    // service refuses to purge anything but an empty draft.
    await resolveQuotes(container).purgeQuoteDraft(compensation.quoteId)
  },
)

/**
 * Opens a quote in `draft` with `aggregate_version = 1` and
 * `spec_revision = 1`, server-side. Status, ownership, price and revision are
 * never accepted from the body: the input is strict and the owner comes from
 * the authenticated context (§8.7.3 G2/G6).
 */
export const createQuoteWorkflow = createWorkflow(
  "create-quote",
  (input: CreateQuoteWorkflowInput) => {
    validateQuoteStep(input)
    const result = createQuoteStep(input)

    // "We received your request." `emitEventStep` releases the event only after
    // this workflow commits, so a compensated draft never announces itself.
    const received = transform({ result }, ({ result }) => ({
      quote_id: result.quote.id,
      moment: "received",
      revision: result.quote.aggregate_version,
    }))
    emitEventStep({ eventName: QUOTE_NOTIFICATION_EVENT, data: received })

    return new WorkflowResponse(result)
  },
)

export default createQuoteWorkflow
