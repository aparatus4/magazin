import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { resolveQuotes } from "../../../../../../lib/quotes/container"
import { toQuoteAnalysisDto } from "../../../../../../lib/quotes/dto"
import {
  requireQuoteCustomerActor,
  retrieveOwnedQuote,
  sendQuoteError,
} from "../../../../../../lib/quotes/http"

/**
 * GET /store/custom/quotes/:id/analysis — the validated analysis and estimate.
 *
 * Only what the contract admits: the parsed geometry (or the rejection code),
 * the server-set price snapshot with its digest, and the status. No raw parser
 * document, no object key, no hash the client did not supply. `reasons` is empty
 * until the parser that computes them persists them (item 2571).
 */
export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { customerId } = requireQuoteCustomerActor(req)
    const quote = await retrieveOwnedQuote(req.scope, req.params.id, customerId)
    const analysis = await resolveQuotes(req.scope).retrieveLatestAnalysis(quote.id)

    res.json({
      status: quote.status,
      spec_revision: quote.spec_revision,
      analysis: toQuoteAnalysisDto(analysis),
      pricing: quote.pricing_snapshot,
      pricing_snapshot_sha256: quote.snapshot_sha256,
    })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
