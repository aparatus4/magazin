import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"

import {
  DEPOSIT_CHECKOUT_POLICY,
  runChargeCheckout,
  type ChargeCheckoutResult,
} from "../../lib/commissions/charge-checkout"
import type { CommissionActor } from "../../modules/commissions/service"

export type SendDepositCheckoutWorkflowInput = {
  commission_id: string
  actor: CommissionActor
}

const sendDepositCheckoutStep = createStep(
  "send-deposit-checkout",
  async (
    input: SendDepositCheckoutWorkflowInput,
    { container }
  ): Promise<StepResponse<ChargeCheckoutResult>> => {
    const result = await runChargeCheckout(container, input, DEPOSIT_CHECKOUT_POLICY)
    return new StepResponse(result)
  }
)

/**
 * Create the deposit checkout for a commission (§9.6, §8.7.3 H3/H6/H9).
 *
 * Requires `deposit_pending` (D1): staff already accepted the quote, so this
 * is the customer's (or staff's) payment step — it never advances the
 * commission itself; only the reconciler's captured-payment guard does that.
 * The output carries the Medusa identities plus the Stripe client secret the
 * storefront needs; a repeat call returns the same identities (D3), and a
 * zero-balance rule does not apply to the deposit (the deposit split must be
 * positive or the call is refused with `NO_DEPOSIT_DUE`).
 *
 * No compensation: a failure leaves any created charge in `requires_payment`
 * with no collection — resumable by a repeat call, visible to the reconciler,
 * and never silently rolled back.
 */
export const sendDepositCheckoutWorkflow = createWorkflow(
  "send-deposit-checkout",
  (input: SendDepositCheckoutWorkflowInput) => {
    const result = sendDepositCheckoutStep(input)
    return new WorkflowResponse(result)
  }
)

export default sendDepositCheckoutWorkflow
