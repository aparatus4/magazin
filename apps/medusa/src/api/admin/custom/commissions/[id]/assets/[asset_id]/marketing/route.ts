import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { loadAdminCommission } from "../../../../../../../../lib/commissions/admin-http"
import { resolveCommissions } from "../../../../../../../../lib/commissions/container"
import { sendCommissionError } from "../../../../../../../../lib/commissions/http"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../../../../lib/staff-access/require-role"
import { AdminMarketingBodySchema, parseBody } from "../../../../validators"

/**
 * POST /admin/custom/commissions/:id/assets/:asset_id/marketing
 *
 * Publish one asset's normalized preview (§9.6 item 2355, D-39). `ops|admin`
 * only — enforced by `requireRole` in middlewares *and* again inside the
 * service, so a matcher gap cannot turn an artist's session into a publisher.
 *
 * The gate lives in the module: the asset's own marketing consent, a supported
 * version, `available` state and a non-null preview. The route only validates
 * the body and projects the result. A replay is a 200 with the same row and no
 * second event.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireStaffActor(req as StaffRequest)
    const body = parseBody(AdminMarketingBodySchema, req.body)

    const service = resolveCommissions(req.scope)
    await service.publishAssetForMarketing({
      asset_id: req.params.asset_id,
      commission_id: req.params.id,
      display_name: body.display_name ?? null,
      actor,
    })

    const commission = await loadAdminCommission(req.scope, req.params.id)
    res.json({ commission })
  } catch (error) {
    sendCommissionError(res, error)
  }
}

/**
 * DELETE /admin/custom/commissions/:id/assets/:asset_id/marketing
 *
 * Take one asset out of the gallery. This is an editorial takedown, not a
 * revocation: the publication fields are cleared but the private preview and the
 * recorded consent stay, so the same consented asset can be published again
 * (D-39). Withdrawing the *permission* is the customer's own route, which also
 * purges the derivative. Idempotent: a second call answers 200, writes no event.
 */
export async function DELETE(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireStaffActor(req as StaffRequest)
    const service = resolveCommissions(req.scope)

    await service.withdrawAssetMarketingWithStaff({
      asset_id: req.params.asset_id,
      commission_id: req.params.id,
      actor,
    })

    const commission = await loadAdminCommission(req.scope, req.params.id)
    res.json({ commission })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
