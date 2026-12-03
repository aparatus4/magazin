import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

import { loadAdminQuote } from "../../../../../../lib/quotes/admin-http"
import { resolveQuotes } from "../../../../../../lib/quotes/container"
import { sendQuoteError } from "../../../../../../lib/quotes/http"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../../lib/staff-access/require-role"
import { AdminSendBodySchema, parseBody } from "../../validators"

/**
 * POST /admin/custom/quotes/:id/send
 *
 * Sends an already-priced estimate (`estimated>sent`, guarded for
 * `finance|admin`). Pricing a quote from the review state is the `price`
 * route's job — it computes the snapshot digest and advances `spec_revision`
 * — so this route refuses a quote with no snapshot rather than emailing a
 * customer a price they could not accept (`QUOTE_NOT_PRICED`).
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireStaffActor(req as StaffRequest)
    const body = parseBody(AdminSendBodySchema, req.body)

    const service = resolveQuotes(req.scope)
    const current = await service.retrieveQuoteOrThrow(req.params.id)
    if (!current.pricing_snapshot || !current.snapshot_sha256) {
      throw new MedusaError(MedusaError.Types.CONFLICT, "QUOTE_NOT_PRICED")
    }

    await service.transitionQuote({
      id: req.params.id,
      expected_status: body.expected_status,
      expected_aggregate_version: body.expected_aggregate_version,
      to_status: "sent",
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
