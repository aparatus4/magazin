import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { loadAdminQuote } from "../../../../../../lib/quotes/admin-http"
import { resolveQuotes } from "../../../../../../lib/quotes/container"
import { sendQuoteError } from "../../../../../../lib/quotes/http"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../../lib/staff-access/require-role"
import { AdminReplacementBodySchema, parseBody } from "../../validators"

/**
 * POST /admin/custom/quotes/:id/replacement-upload
 *
 * Ask the customer for a new model (§9.7 items 2574/2577). The status stays
 * where it is — the edge back to `upload_pending` is the customer's to take
 * when they actually upload — and the request is recorded as one version-
 * bumping event. `message` is what the customer reads; `private_note` does not
 * leave the studio.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireStaffActor(req as StaffRequest)
    const body = parseBody(AdminReplacementBodySchema, req.body)

    await resolveQuotes(req.scope).requestQuoteReplacement({
      quote_id: req.params.id,
      expected_aggregate_version: body.expected_aggregate_version,
      actor,
      message: body.message ?? null,
      private_note: body.private_note ?? null,
    })

    const quote = await loadAdminQuote(req.scope, req.params.id)
    res.json({ quote })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
