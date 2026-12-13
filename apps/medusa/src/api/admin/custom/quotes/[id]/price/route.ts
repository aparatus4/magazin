import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { loadAdminQuote } from "../../../../../../lib/quotes/admin-http"
import { sendQuoteError } from "../../../../../../lib/quotes/http"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../../lib/staff-access/require-role"
import { staffReviseQuoteWorkflow } from "../../../../../../workflows/quotes/staff-revise-quote"
import { AdminPriceBodySchema, parseBody } from "../../validators"

/**
 * POST /admin/custom/quotes/:id/price
 *
 * Staff price a quote and send it (§9.7 items 2575/2577/2592). The snapshot is
 * validated as a strict contract, digested server-side, and stored with a new
 * `spec_revision`; pricing and sending are one act because the customer's
 * accept call echoes the digest of the exact snapshot they saw. The engine that
 * *computes* a snapshot is item 2573 — until it exists these are numbers a
 * person entered, never a client-supplied unit price.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireStaffActor(req as StaffRequest)
    const body = parseBody(AdminPriceBodySchema, req.body)

    await staffReviseQuoteWorkflow(req.scope).run({
      input: {
        quote_id: req.params.id,
        actor,
        snapshot: body.snapshot,
        expires_at: body.expires_at,
        expected_aggregate_version: body.expected_aggregate_version,
        message: body.message ?? null,
        private_note: body.private_note ?? null,
      },
    })

    const quote = await loadAdminQuote(req.scope, req.params.id)
    res.json({ quote })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
