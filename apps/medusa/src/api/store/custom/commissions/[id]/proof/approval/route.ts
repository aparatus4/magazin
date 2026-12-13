import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { resolveCommissions } from "../../../../../../../lib/commissions/container"
import { toCommissionDto } from "../../../../../../../lib/commissions/dto"
import { requireCustomerActor, sendCommissionError } from "../../../../../../../lib/commissions/http"
import { approveProofWorkflow } from "../../../../../../../workflows/commissions/approve-proof"
import { ApproveProofBodySchema, parseBody } from "../../../validators"

/**
 * POST /store/custom/commissions/:id/proof/approval
 *
 * `expected_aggregate_version` and `proof_revision` are the customer's optimistic
 * tokens: the service compares them in the same CAS as the status, so approving a
 * proof that has since been replaced is refused rather than applied.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireCustomerActor(req)
    const parsed = parseBody(ApproveProofBodySchema, req.body)

    const { result } = await approveProofWorkflow(req.scope).run({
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
