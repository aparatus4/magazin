import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { toQuoteSummary } from "../../../../../../lib/quotes/dto"
import {
  requireQuoteCustomerActor,
  sendQuoteError,
} from "../../../../../../lib/quotes/http"
import { convertQuoteToCartWorkflow } from "../../../../../../workflows/quotes/convert-quote-to-cart"
import { EmptyBodySchema, parseBody } from "../../validators"

/**
 * POST /store/custom/quotes/:id/checkout — accepted quote to Medusa cart.
 *
 * The line is priced from the accepted server snapshot; the body is empty and
 * strict, so a client cannot name a price, a customer or a currency. A repeat
 * returns the same open cart rather than creating a second one.
 *
 * The payment session is deliberately not created here: item 2576 owns the
 * one full-payment checkout, and this route's job is the cart.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireQuoteCustomerActor(req)
    parseBody(EmptyBodySchema, req.body)

    const { result } = await convertQuoteToCartWorkflow(req.scope).run({
      input: { quote_id: req.params.id, actor },
    })

    res.status(201).json({
      cart_id: result.cart_id,
      created: result.created,
      quote: toQuoteSummary(result.quote),
    })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
