import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { resolveCommissions } from "../../../../../lib/commissions/container"
import { toCommissionDto } from "../../../../../lib/commissions/dto"
import {
  commissionNotFound,
  isCodedErrorOfType,
  requireCustomerActor,
  sendCommissionError,
} from "../../../../../lib/commissions/http"
import { hasMatchingCustomerLink } from "../../../../../lib/commissions/customer-link"
import type { CommissionRow } from "../../../../../modules/commissions/service"

/**
 * GET /store/custom/commissions/:id — the owner's safe DTO only.
 *
 * A commission that does not exist and one owned by somebody else produce the
 * same 404 body, so ids cannot be probed.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { customerId } = requireCustomerActor(req)
    const service = resolveCommissions(req.scope)

    let commission: CommissionRow
    try {
      commission = await service.retrieveCommissionOrThrow(req.params.id)
    } catch (error) {
      if (isCodedErrorOfType(error, "not_found")) throw commissionNotFound()
      throw error
    }
    if (commission.owner_customer_id !== customerId) throw commissionNotFound()
    // §8.7.3 G2: the link and the index must agree. A dangling commission
    // answers the same 404 as a foreign id.
    if (!(await hasMatchingCustomerLink(req.scope, commission))) {
      throw commissionNotFound()
    }

    const [assets, events, charges] = await Promise.all([
      service.listAssets(commission.id),
      service.listCommissionEventsFor(commission.id),
      service.listChargesFor(commission.id),
    ])

    res.json({ commission: toCommissionDto(commission, assets, events, charges) })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
