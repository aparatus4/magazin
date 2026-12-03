import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { loadAdminCommission } from "../../../../../../lib/commissions/admin-http"
import { sendCommissionError } from "../../../../../../lib/commissions/http"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../../lib/staff-access/require-role"
import { setCommissionPriceWorkflow } from "../../../../../../workflows/commissions/set-commission-price"
import { AdminPriceBodySchema, parseBody } from "../../validators"

/**
 * POST /admin/custom/commissions/:id/price
 *
 * Finance (or admin) writes the immutable price snapshot. `deposit + balance =
 * total` is enforced by the contract and again by the service; the snapshot is
 * canonicalised and hashed server-side, so a re-price is a new version with its
 * own hash and event rather than an edit in place.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireStaffActor(req as StaffRequest)
    const body = parseBody(AdminPriceBodySchema, req.body)

    const { result } = await setCommissionPriceWorkflow(req.scope).run({
      input: {
        id: req.params.id,
        expected_aggregate_version: body.expected_aggregate_version,
        snapshot: body.snapshot,
        actor,
      },
    })

    const commission = await loadAdminCommission(req.scope, result.id)
    res.json({ commission })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
