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
 * POST /admin/custom/quotes/:id/approve
 *
 * A reviewed quote is approved and becomes `estimated` — the state item 2573's
 * engine prices from. The edge (`review_required>estimated`) is guarded for
 * `finance|admin` in the module table, so the route cannot widen it; the role
 * matcher in `middlewares.ts` runs the same list first.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireStaffActor(req as StaffRequest)
    const body = parseBody(AdminReviewBodySchema, req.body)

    await resolveQuotes(req.scope).transitionQuote({
      id: req.params.id,
      expected_status: body.expected_status,
      expected_aggregate_version: body.expected_aggregate_version,
      to_status: "estimated",
      actor,
      reason: body.message ?? null,
      private_note: body.private_note ?? null,
    })

    const quote = await loadAdminQuote(req.scope, req.params.id)
    res.json({ quote })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
