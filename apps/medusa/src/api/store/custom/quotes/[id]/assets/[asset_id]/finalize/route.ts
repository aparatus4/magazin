import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { toQuoteAssetDto, toQuoteSummary } from "../../../../../../../../lib/quotes/dto"
import {
  requireQuoteCustomerActor,
  sendQuoteError,
} from "../../../../../../../../lib/quotes/http"
import { finalizeQuoteUploadWorkflow } from "../../../../../../../../workflows/quotes/finalize-upload"
import { FinalizeBodySchema, parseBody } from "../../../../validators"

/**
 * POST /store/custom/quotes/:id/assets/:asset_id/finalize
 *
 * The claim is what the browser reports; the workflow measures the stored object
 * itself — size, canonical content type, magic bytes, SHA-256 — and treats a
 * repeat as a replay, not an error. The asset id is resolved through the quote,
 * so an asset from another quote answers the same coded 404.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireQuoteCustomerActor(req)
    const claim = parseBody(FinalizeBodySchema, req.body)

    const { result } = await finalizeQuoteUploadWorkflow(req.scope).run({
      input: {
        quote_id: req.params.id,
        asset_id: req.params.asset_id,
        actor,
        claim,
      },
    })

    res.json({
      asset: toQuoteAssetDto(result.asset),
      quote: toQuoteSummary(result.quote),
      already_finalized: result.already_finalized,
      job_id: result.job_id,
      queued: result.queued,
    })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
