import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { resolveQuotes } from "../../../../../lib/quotes/container"
import { toQuoteDto } from "../../../../../lib/quotes/dto"
import {
  requireQuoteCustomerActor,
  retrieveOwnedQuote,
  sendQuoteError,
} from "../../../../../lib/quotes/http"

/**
 * GET /store/custom/quotes/:id — the owner's quote.
 *
 * Authorisation is the row's own owner plus exactly one live Quote↔Customer
 * link naming that owner; a missing id and a foreign id answer the same coded
 * 404, so the route is not an existence oracle. The projection never carries a
 * storage key, a hash the client did not supply, or a staff-only field.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { customerId } = requireQuoteCustomerActor(req)
    const quote = await retrieveOwnedQuote(req.scope, req.params.id, customerId)

    const service = resolveQuotes(req.scope)
    const [assets, events, analysis] = await Promise.all([
      service.listAssets(quote.id),
      service.listEventsFor(quote.id),
      service.retrieveLatestAnalysis(quote.id),
    ])

    res.json({ quote: toQuoteDto(quote, assets, events, analysis) })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
