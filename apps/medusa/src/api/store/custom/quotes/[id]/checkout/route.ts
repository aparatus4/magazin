import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { toQuoteSummary } from "../../../../../../lib/quotes/dto"
import { prepareQuotePayment } from "../../../../../../lib/quotes/checkout"
import {
  requireQuoteCustomerActor,
  sendQuoteError,
} from "../../../../../../lib/quotes/http"
import { resolveQuotes } from "../../../../../../lib/quotes/container"
import { QuoteCheckoutBodySchema, parseBody } from "../../validators"

/**
 * POST /store/custom/quotes/:id/checkout — accepted quote to a payable cart.
 *
 * One call prepares the whole full-payment checkout (§9.7 item 2576): the
 * server-priced cart, the region's shipping method, the Payment Collection and
 * the Stripe Payment Session whose client secret the page mounts. The body can
 * carry the customer's own email and Romania delivery address, and (when more
 * than one option exists) the shipping option id; it can never carry a price,
 * a currency, a customer or a cart id — the schema is strict, so those are a
 * 400 naming the key.
 *
 * The route stays outside the idempotency replay surface because its response
 * carries a payment credential (§8.7.3 J). A repeat call reuses the cart, the
 * collection and a still-live session and answers the same secret.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireQuoteCustomerActor(req)
    const request = parseBody(QuoteCheckoutBodySchema, req.body)

    const checkout = await prepareQuotePayment(req.scope, {
      quote_id: req.params.id,
      actor,
      request,
    })

    const quote = await resolveQuotes(req.scope).retrieveQuoteOrThrow(req.params.id)
    res.status(checkout.created ? 201 : 200).json({
      checkout,
      quote: toQuoteSummary(quote),
    })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
