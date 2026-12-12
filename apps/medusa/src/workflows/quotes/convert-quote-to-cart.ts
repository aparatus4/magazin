import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"

import {
  buildQuoteCheckout,
  type QuoteCheckoutResult,
} from "../../lib/quotes/checkout"
import type { QuoteActor } from "../../modules/quotes/service"

export type ConvertQuoteToCartWorkflowInput = {
  quote_id: string
  actor: QuoteActor
}

/**
 * Convert an accepted quote into one server-priced Medusa cart (§9.7 item 2575).
 *
 * The entire conversion runs in one step because the parts are not separable
 * without leaving a cart nobody could find: the cart, its line item and the
 * Quote↔Cart link are written together, and only then does the aggregate move
 * to `converted`. A replay finds the existing open cart or the existing link
 * and returns it — never a second cart for the same acceptance.
 *
 * There is deliberately no compensation. A half-built cart is recoverable (the
 * replay path finds it) whereas a rolled-back one loses the record of an
 * acceptance the customer already made; the quote stays `accepted` and the next
 * call resumes.
 */
const convertStep = createStep(
  "convert-quote-to-cart",
  async (
    input: ConvertQuoteToCartWorkflowInput,
    { container },
  ): Promise<StepResponse<QuoteCheckoutResult>> => {
    const result = await buildQuoteCheckout(container, input)
    return new StepResponse(result)
  },
)

export const convertQuoteToCartWorkflow = createWorkflow(
  "convert-quote-to-cart",
  (input: ConvertQuoteToCartWorkflowInput) => {
    const result = convertStep(input)
    return new WorkflowResponse(result)
  },
)

export default convertQuoteToCartWorkflow
