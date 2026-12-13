import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { sendCommissionError } from "../../../../../../../../lib/commissions/http"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../../../../lib/staff-access/require-role"
import { finalizeUploadWorkflow } from "../../../../../../../../workflows/commissions/finalize-upload"
import { AdminFinalizeUploadBodySchema, parseBody } from "../../../../validators"

/**
 * POST /admin/custom/commissions/:id/assets/:asset_id/finalize — the staff half
 * of the proof upload (§12 B-1).
 *
 * The claim is what the browser reports; the workflow measures the stored object
 * itself and treats a repeat as a replay (`already_finalized`), not an error.
 * `finalizeUploadWorkflow` already skips the customer-ownership check for a staff
 * actor and re-checks the role on the asset, so this route adds authentication
 * and the body ceiling, not a second copy of the rule.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireStaffActor(req as StaffRequest)
    const claim = parseBody(AdminFinalizeUploadBodySchema, req.body)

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
