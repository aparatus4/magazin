import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { loadAdminCommission } from "../../../../../../lib/commissions/admin-http"
import { sendCommissionError } from "../../../../../../lib/commissions/http"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../../lib/staff-access/require-role"
import { createProofRevisionWorkflow } from "../../../../../../workflows/commissions/create-proof-revision"
import { AdminProofBodySchema, parseBody } from "../../validators"

/**
 * POST /admin/custom/commissions/:id/proof — artist sends a proof revision.
 *
 * The asset must already exist (uploaded through the same private pipeline as a
 * source photo), so this route records the revision, not a file. It bumps
 * `proof_revision`, binds the asset to it and moves the commission to
 * `proof_sent` in one transaction; every approval already in flight for the
 * previous revision now fails its CAS.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireStaffActor(req as StaffRequest)
    const body = parseBody(AdminProofBodySchema, req.body)

    const { result } = await createProofRevisionWorkflow(req.scope).run({
      input: {
        id: req.params.id,
        expected_status: body.expected_status,
        expected_aggregate_version: body.expected_aggregate_version,
        asset_id: body.asset_id,
        actor,
      },
    })

    const commission = await loadAdminCommission(
      req.scope,
      result.commission.id
    )
    res.json({ commission, proof_revision: result.proof_revision })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
