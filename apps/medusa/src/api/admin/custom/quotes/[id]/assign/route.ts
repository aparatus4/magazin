import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { loadAdminQuote } from "../../../../../../lib/quotes/admin-http"
import { resolveQuotes } from "../../../../../../lib/quotes/container"
import { sendQuoteError } from "../../../../../../lib/quotes/http"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../../lib/staff-access/require-role"
import { AdminAssignBodySchema, parseBody } from "../../validators"

/**
 * POST /admin/custom/quotes/:id/assign
 *
 * Ops (or admin) assigns the staff owner. Assignment is not a lifecycle
 * transition, so the module advances the aggregate version and appends one
 * audit event with the same CAS token every other write uses — a stale tab
 * cannot overwrite a newer assignment. `assigned_staff_user_id: null` clears it.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireStaffActor(req as StaffRequest)
    const body = parseBody(AdminAssignBodySchema, req.body)

    await resolveQuotes(req.scope).assignQuote({
      quote_id: req.params.id,
      assigned_staff_user_id: body.assigned_staff_user_id,
      expected_aggregate_version: body.expected_aggregate_version,
      actor,
      private_note: body.private_note ?? null,
    })

    // A no-op repeat returns the row unchanged; the board re-renders one shape.
    const quote = await loadAdminQuote(req.scope, req.params.id)
    res.json({ quote })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
