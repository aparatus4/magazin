import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

import { loadAdminQuote } from "../../../../../../lib/quotes/admin-http"
import { resolveQuotes } from "../../../../../../lib/quotes/container"
import { sendQuoteError } from "../../../../../../lib/quotes/http"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../../lib/staff-access/require-role"
import { AdminReviewBodySchema, parseBody } from "../../validators"

/**
 * POST /admin/custom/quotes/:id/reject
 *
 * A reviewed quote is rejected (`review_required>rejected`, guarded for
 * `ops|admin`). A customer-visible reason is required: a refusal with no
 * explanation is a support ticket, and the event trail is the only place the
 * customer can read why the studio said no.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireStaffActor(req as StaffRequest)
    const body = parseBody(AdminReviewBodySchema, req.body)

    const reason = body.message?.trim()
    if (!reason) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "REJECTION_REASON_REQUIRED",
      )
    }

    await resolveQuotes(req.scope).transitionQuote({
      id: req.params.id,
      expected_status: body.expected_status,
      expected_aggregate_version: body.expected_aggregate_version,
      to_status: "rejected",
      actor,
      reason,
      private_note: body.private_note ?? null,
    })

    const quote = await loadAdminQuote(req.scope, req.params.id)
    res.json({ quote })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
