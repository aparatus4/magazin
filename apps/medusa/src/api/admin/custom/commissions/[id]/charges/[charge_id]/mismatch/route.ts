import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { resolveCommissions } from "../../../../../../../../lib/commissions/container"
import { loadAdminCommission } from "../../../../../../../../lib/commissions/admin-http"
import {
  isCodedErrorOfType,
  sendCommissionError,
  chargeNotFound,
} from "../../../../../../../../lib/commissions/http"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../../../../lib/staff-access/require-role"
import { resolveChargeMismatchWorkflow } from "../../../../../../../../workflows/commissions/resolve-charge-mismatch"
import { AdminMismatchBodySchema, parseBody } from "../../../../validators"

/**
 * POST /admin/custom/commissions/:id/charges/:charge_id/mismatch
 *
 * Finance (or admin) resolves a charge whose provider exposure has been audited
 * down to zero. The charge must belong to the commission in the path: a charge id
 * from another commission answers the same uniform `CHARGE_NOT_FOUND` a missing
 * one does, so the route cannot be used to probe charge ids.
 *
 * `mismatch_resolved` is the only status that un-blocks a new charge decision; it
 * is not a cancel and it implies no refund.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireStaffActor(req as StaffRequest)
    const body = parseBody(AdminMismatchBodySchema, req.body)

    const service = resolveCommissions(req.scope)
    let charge
    try {
      charge = await service.retrieveChargeOrThrow(req.params.charge_id)
    } catch (error) {
      if (isCodedErrorOfType(error, "not_found")) throw chargeNotFound()
      throw error
    }
    if (charge.commission_id !== req.params.id) throw chargeNotFound()

    const { result } = await resolveChargeMismatchWorkflow(req.scope).run({
      input: {
        charge_id: charge.id,
        note: body.note ?? null,
        actor,
      },
    })

    const commission = await loadAdminCommission(req.scope, req.params.id)
    res.json({ commission, mismatch: result })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
