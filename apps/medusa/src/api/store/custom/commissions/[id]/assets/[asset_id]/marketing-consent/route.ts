import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

import { resolveCommissions } from "../../../../../../../../lib/commissions/container"
import { hasMatchingCustomerLink } from "../../../../../../../../lib/commissions/customer-link"
import { toCommissionDto } from "../../../../../../../../lib/commissions/dto"
import {
  requireCustomerActor,
  sendCommissionError,
} from "../../../../../../../../lib/commissions/http"
import { resolveMediaStorage } from "../../../../../../../../lib/media"

/**
 * DELETE /store/custom/commissions/:id/assets/:asset_id/marketing-consent
 *
 * The owner withdrawing her promotional permission (§11 D-39 decision 8).
 *
 * Authorization is the same triple the other customer asset routes use and
 * happens before the asset is read: the authenticated customer is the
 * commission's `owner_customer_id`, the Commission↔Customer Module Link exists
 * exactly once and names her, and the asset belongs to that commission. Every
 * failure — foreign commission, foreign asset, dangling link, malformed id — is
 * one byte-identical coded `ASSET_NOT_FOUND`, so nothing can be probed.
 *
 * The module then clears the recorded consent **and** un-publishes, purging the
 * published object first. A repeat call is a 200 with `already_private: true`
 * and writes no second event.
 */
export async function DELETE(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor, customerId } = requireCustomerActor(req)
    const service = resolveCommissions(req.scope)

    let commission
    try {
      commission = await service.retrieveCommissionOrThrow(req.params.id)
    } catch {
      throw assetNotFound()
    }
    if (commission.owner_customer_id !== customerId) throw assetNotFound()
    if (!(await hasMatchingCustomerLink(req.scope, commission))) throw assetNotFound()

    let asset
    try {
      asset = await service.retrieveAssetOrThrow(req.params.asset_id)
    } catch {
      throw assetNotFound()
    }
    if (asset.commission_id !== commission.id) throw assetNotFound()

    const alreadyPrivate =
      asset.marketing_consent_version === null &&
      asset.public_derivative_key === null &&
      asset.marketing_published_at === null

    const withdrawn = await service.withdrawMarketingConsentForCustomer({
      asset_id: asset.id,
      commission_id: commission.id,
      actor,
      purgeObject: async (key: string) =>
        await resolveMediaStorage(req.scope).purge("quarantine", key),
    })

    const [assets, events, charges] = await Promise.all([
      service.listAssets(commission.id),
      service.listCommissionEventsFor(commission.id),
      service.listChargesFor(commission.id),
    ])

    res.json({
      commission: toCommissionDto(commission, assets, events, charges),
      withdrawn_asset_id: withdrawn.id,
      already_private: alreadyPrivate,
    })
  } catch (error) {
    sendCommissionError(res, error)
  }
}

/** One answer for every "you may not have this" case. */
function assetNotFound(): MedusaError {
  return new MedusaError(MedusaError.Types.NOT_FOUND, "ASSET_NOT_FOUND")
}
