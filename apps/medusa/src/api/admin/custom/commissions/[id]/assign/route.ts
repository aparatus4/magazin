import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { loadAdminCommission } from "../../../../../../lib/commissions/admin-http"
import { sendCommissionError } from "../../../../../../lib/commissions/http"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../../lib/staff-access/require-role"
import { assignCommissionWorkflow } from "../../../../../../workflows/commissions/assign-commission"
import { AdminAssignBodySchema, parseBody } from "../../validators"

/**
 * POST /admin/custom/commissions/:id/assign
 *
 * Ops (or admin) assigns the artist. The workflow refuses an assignee who holds
 * no `artist` role, so a commission cannot be parked on a queue nobody can
 * advance. The CAS token keeps a stale tab from overwriting a newer assignment.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireStaffActor(req as StaffRequest)
    const body = parseBody(AdminAssignBodySchema, req.body)

    const { result } = await assignCommissionWorkflow(req.scope).run({
      input: {
        id: req.params.id,
        assigned_user_id: body.assigned_user_id,
        expected_aggregate_version: body.expected_aggregate_version,
        actor,
        reason: body.private_note ?? null,
      },
    })

    // `result.event` is null on a no-op repeat; the DTO carries the row.
    const commission = await loadAdminCommission(req.scope, result.commission.id)
    res.json({ commission })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
