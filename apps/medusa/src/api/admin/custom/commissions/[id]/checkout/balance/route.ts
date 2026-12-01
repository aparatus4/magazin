import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { sendCommissionError } from "../../../../../../../lib/commissions/http"
import {
  requireStaffActor,
  type StaffRequest,
} from "../../../../../../../lib/staff-access/require-role"
import { createBalanceCheckoutWorkflow } from "../../../../../../../workflows/commissions/create-balance-checkout"
import { EmptyBodySchema, parseBody } from "../../../validators"

/**
 * POST /admin/custom/commissions/:id/checkout/balance
 *
 * Finance (or admin) opens the balance checkout once the commission is in
 * `balance_pending`. The amount is recomputed from payment truth, never taken
 * from the body; a zero balance answers `NO_BALANCE_DUE` and creates nothing. A
 * repeat call returns the same charge, cart and client secret.
 */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    const { actor } = requireStaffActor(req as StaffRequest)
    parseBody(EmptyBodySchema, req.body)

    const { result } = await createBalanceCheckoutWorkflow(req.scope).run({
      input: { commission_id: req.params.id, actor },
    })

    res.status(201).json({ checkout: result })
  } catch (error) {
    sendCommissionError(res, error)
  }
}
