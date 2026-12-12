import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { resolveQuotes } from "../../../../../../lib/quotes/container"
import { toQuoteDto } from "../../../../../../lib/quotes/dto"
import {
  requireQuoteCustomerActor,
  sendQuoteError,
} from "../../../../../../lib/quotes/http"
import { acceptQuoteWorkflow } from "../../../../../../workflows/quotes/accept-quote"
import { AcceptBodySchema, parseBody } from "../../validators"

/**
 * POST /store/custom/quotes/:id/accept — the customer's one acceptance.
 *
 * The body is the exact revision and digest the customer was shown, not "yes":
 * the module compares owner, `sent` status, expiry, aggregate version, spec
 * revision and the snapshot digest before the CAS. A price that moved underneath
 * the page answers `PRICE_DRIFT` and needs a new acceptance.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireQuoteCustomerActor(req)
    const body = parseBody(AcceptBodySchema, req.body)

    const { result } = await acceptQuoteWorkflow(req.scope).run({
      input: { quote_id: req.params.id, actor, request: body },
    })

    const service = resolveQuotes(req.scope)
    const [assets, events, analysis] = await Promise.all([
      service.listAssets(result.quote.id),
      service.listEventsFor(result.quote.id),
      service.retrieveLatestAnalysis(result.quote.id),
    ])

    res.json({ quote: toQuoteDto(result.quote, assets, events, analysis) })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
