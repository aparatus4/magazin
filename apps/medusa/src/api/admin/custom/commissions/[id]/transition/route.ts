import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { loadAdminCommission } from "../../../../../../lib/commissions/admin-http"
import { sendCommissionError } from "../../../../../../lib/commissions/http"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../../lib/staff-access/require-role"
import { transitionCommissionWorkflow } from "../../../../../../workflows/commissions/transition-commission"
import { AdminTransitionBodySchema, parseBody } from "../../validators"

/**
 * POST /admin/custom/commissions/:id/transition — the staff state machine.
 *
 * The route guard admits any staff role; the *edge* decides which one, inside
 * `COMMISSION_TRANSITION_GUARDS` (pricing edges are finance, proof edges artist,
 * shipping ops). The CAS on (status, aggregate_version) and the event append
 * happen in one module transaction, so two admins cannot both win.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireStaffActor(req as StaffRequest)
    const body = parseBody(AdminTransitionBodySchema, req.body)

    const { result } = await transitionCommissionWorkflow(req.scope).run({
      input: {
        id: req.params.id,
        expected_status: body.expected_status,
        expected_aggregate_version: body.expected_aggregate_version,
        to_status: body.to_status,
        actor,
        reason: body.customer_message ?? null,
        private_note: body.private_note ?? null,
        proof_revision: body.proof_revision ?? null,
      },
    })

    const commission = await loadAdminCommission(req.scope, result.commission.id)
    res.json({ commission })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
