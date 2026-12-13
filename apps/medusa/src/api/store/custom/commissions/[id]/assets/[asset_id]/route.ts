import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { resolveCommissions } from "../../../../../../../lib/commissions/container"
import { toCommissionDto } from "../../../../../../../lib/commissions/dto"
import { requireCustomerActor, sendCommissionError } from "../../../../../../../lib/commissions/http"
import { deleteCommissionAssetWorkflow } from "../../../../../../../workflows/commissions/delete-commission-asset"

/**
 * DELETE /store/custom/commissions/:id/assets/:asset_id
 *
 * The customer's "delete on request" (§9.6 item 2357): the photograph is removed
 * immediately, with no 30-day window and regardless of promotional consent. The
 * asset id is the row id the detail DTO already carries for the uploader; no
 * object key, bucket or filename is ever accepted from the caller.
 *
 * Answers the full commission DTO so the page can re-render the timeline and the
 * remaining photographs from one round trip. Every refusal — foreign commission,
 * foreign asset, asset of another commission, dangling link, malformed id — is
 * the same coded `ASSET_NOT_FOUND`, and a repeat call answers `200` with
 * `already_deleted: true`.
 */
export async function DELETE(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireCustomerActor(req)

    const { result } = await deleteCommissionAssetWorkflow(req.scope).run({
      input: {
        commission_id: req.params.id,
        asset_id: req.params.asset_id,
        actor,
      },
    })

    const service = resolveCommissions(req.scope)
    const [assets, events, charges] = await Promise.all([
      service.listAssets(result.commission.id),
      service.listCommissionEventsFor(result.commission.id),
      service.listChargesFor(result.commission.id),
    ])

    res.json({
      commission: toCommissionDto(result.commission, assets, events, charges),
      deleted_asset_id: result.asset.id,
      objects_removed: result.objects_removed,
      already_deleted: result.already_deleted,
    })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
