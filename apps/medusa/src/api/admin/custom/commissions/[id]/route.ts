import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { loadAdminCommission } from "../../../../../lib/commissions/admin-http"
import { sendCommissionError } from "../../../../../lib/commissions/http"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../lib/staff-access/require-role"

/**
 * GET /admin/custom/commissions/:id — the full staff view.
 *
 * Identity is checked by `authenticate("user")` and authority by `requireRole`
 * in `src/api/middlewares.ts`; the handler re-derives the actor so a matcher gap
 * fails closed. Asset object keys are never part of this DTO: previews come from
 * the private-asset resolver, which checks ownership and state per request
 * (§8.7.3 C).
 */
export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    requireStaffActor(req as StaffRequest)
    const commission = await loadAdminCommission(req.scope, req.params.id)
    res.json({ commission })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
