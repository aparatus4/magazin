import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { loadAdminQuote } from "../../../../../lib/quotes/admin-http"
import { sendQuoteError } from "../../../../../lib/quotes/http"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../lib/staff-access/require-role"

/**
 * GET /admin/custom/quotes/:id — the full staff view (§9.7 item 2577).
 *
 * Identity is checked by `authenticate("user")` and authority by `requireRole`
 * in `src/api/middlewares.ts`; the handler re-derives the actor so a matcher gap
 * fails closed. Object keys are never part of this DTO: a model is read only
 * through the short-lived preview route, which checks the asset's state first.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    requireStaffActor(req as StaffRequest)
    const quote = await loadAdminQuote(req.scope, req.params.id)
    res.json({ quote })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
