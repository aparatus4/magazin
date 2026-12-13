import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { requireCustomerActor, sendCommissionError } from "../../../../../../../lib/commissions/http"
import { sendDepositCheckoutWorkflow } from "../../../../../../../workflows/commissions/send-deposit-checkout"
import { EmptyBodySchema, parseBody } from "../../../validators"

/**
 * POST /store/custom/commissions/:id/checkout/deposit
 *
 * The amount is server-computed from the approved snapshot; the body is empty
 * and strict, so a client cannot name a price or a customer. A repeat call
 * returns the same charge, cart and client secret.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireCustomerActor(req)
    parseBody(EmptyBodySchema, req.body)

    const { result } = await sendDepositCheckoutWorkflow(req.scope).run({
      input: { commission_id: req.params.id, actor },
    })

    res.status(201).json({ checkout: result })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
