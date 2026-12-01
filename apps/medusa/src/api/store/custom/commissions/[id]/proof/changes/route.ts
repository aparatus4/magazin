import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { resolveCommissions } from "../../../../../../../lib/commissions/container"
import { toCommissionDto } from "../../../../../../../lib/commissions/dto"
import { requireCustomerActor, sendCommissionError } from "../../../../../../../lib/commissions/http"
import { requestProofChangesWorkflow } from "../../../../../../../workflows/commissions/request-proof-changes"
import { parseBody, RequestProofChangesBodySchema } from "../../../validators"

/**
 * POST /store/custom/commissions/:id/proof/changes
 *
 * The message is bounded by the contract (1..1000 after trimming); anything
 * longer is a 400 naming `message`, never a truncated note.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireCustomerActor(req)
    const parsed = parseBody(RequestProofChangesBodySchema, req.body)

    const { result } = await requestProofChangesWorkflow(req.scope).run({
      input: { id: req.params.id, actor, ...parsed },
    })

    const service = resolveCommissions(req.scope)
    const [assets, events, charges] = await Promise.all([
      service.listAssets(result.commission.id),
      service.listCommissionEventsFor(result.commission.id),
      service.listChargesFor(result.commission.id),
    ])

    res.json({ commission: toCommissionDto(result.commission, assets, events, charges) })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
