import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

import { resolveCommissions } from "../../../../lib/commissions/container"
import { toCommissionDto } from "../../../../lib/commissions/dto"
import {
  requireCustomerActor,
  sendCommissionError,
} from "../../../../lib/commissions/http"
import { createCommissionWorkflow } from "../../../../workflows/commissions/create-commission"
import { CreateCommissionBodySchema, parseBody } from "./validators"

/**
 * POST /store/custom/commissions — start a brief.
 *
 * Ownership comes from the request context, never the body; the workflow is the
 * only writer. The response is the same safe DTO the detail route returns, so
 * the storefront has one shape for a commission everywhere.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor, customerId } = requireCustomerActor(req)
    const parsed = parseBody(CreateCommissionBodySchema, req.body)

    // The create workflow records the accepted consent version, so a brief
    // without the block would fail deeper in with no actionable message.
    if (!parsed.source_photo_consent) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Invalid request body: source_photo_consent: required to start a commission"
      )
    }

    const { result } = await createCommissionWorkflow(req.scope).run({
      input: { ...parsed, owner_customer_id: customerId, actor },
    })

    const service = resolveCommissions(req.scope)
    const [assets, events, charges] = await Promise.all([
      service.listAssets(result.id),
      service.listCommissionEventsFor(result.id),
      service.listChargesFor(result.id),
    ])

    res.status(201).json({ commission: toCommissionDto(result, assets, events, charges) })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
