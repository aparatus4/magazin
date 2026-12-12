import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { completeQuoteCheckout } from "../../../../../../lib/quotes/checkout"
import {
  requireQuoteCustomerActor,
  sendQuoteError,
} from "../../../../../../lib/quotes/http"
import { EmptyBodySchema, parseBody } from "../../validators"

/**
 * POST /store/custom/quotes/:id/complete — the paid cart becomes one order.
 *
 * Completion runs Medusa's own `completeCartWorkflow`: it validates the cart,
 * authorizes or captures the Stripe session, creates the order and emits
 * `order.placed`, and it is idempotent per cart id. This route adds the quote:
 * the owner gate, the single-use Quote↔Order link (written here so the response
 * is truthful, and again by the `order.placed` subscriber), and a coded refusal
 * instead of a provider message — `PAYMENT_INCOMPLETE` is what an unconfirmed
 * card looks like, and no Stripe text reaches the client.
 *
 * The body is empty and strict; the amount and the currency come from the cart
 * the server built. A repeat answers the same order with `created: false`.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireQuoteCustomerActor(req)
    parseBody(EmptyBodySchema, req.body)

    const completion = await completeQuoteCheckout(req.scope, {
      quote_id: req.params.id,
      actor,
    })

    res.status(completion.created ? 201 : 200).json(completion)
  } catch (error) {
    sendQuoteError(res, error)
  }
}
