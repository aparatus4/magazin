import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { requireCustomerActor, sendCommissionError } from "../../../../../../../../lib/commissions/http"
import { finalizeUploadWorkflow } from "../../../../../../../../workflows/commissions/finalize-upload"
import { FinalizeUploadBodySchema, parseBody } from "../../../../validators"

/**
 * POST /store/custom/commissions/:id/assets/:asset_id/finalize
 *
 * The claim is what the browser reports; the workflow measures the stored object
 * itself and treats a repeat as a replay (`already_finalized`), not an error.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireCustomerActor(req)
    const claim = parseBody(FinalizeUploadBodySchema, req.body)

    const { result } = await finalizeUploadWorkflow(req.scope).run({
      input: {
        commission_id: req.params.id,
        asset_id: req.params.asset_id,
        actor,
        claim,
      },
    })

    res.json({
      asset: result.asset,
      already_finalized: result.already_finalized,
      job_id: result.job_id,
    })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
