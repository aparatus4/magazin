import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { requireCustomerActor, sendCommissionError } from "../../../../../../../lib/commissions/http"
import { createBalanceCheckoutWorkflow } from "../../../../../../../workflows/commissions/create-balance-checkout"
import { EmptyBodySchema, parseBody } from "../../../validators"

/**
 * POST /store/custom/commissions/:id/checkout/balance
 *
 * The remaining balance is recomputed from payment truth, never from the row;
 * the body is empty and strict, so a client cannot name an amount or a customer.
 * A zero balance answers `NO_BALANCE_DUE` and creates nothing.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireCustomerActor(req)
    parseBody(EmptyBodySchema, req.body)

    const { result } = await createBalanceCheckoutWorkflow(req.scope).run({
      input: { commission_id: req.params.id, actor },
    })

    res.status(201).json({ checkout: result })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
