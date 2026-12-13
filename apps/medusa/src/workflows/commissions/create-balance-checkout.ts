import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"

import {
  BALANCE_CHECKOUT_POLICY,
  runChargeCheckout,
  type ChargeCheckoutResult,
} from "../../lib/commissions/charge-checkout"
import type { CommissionActor } from "../../modules/commissions/service"

export type CreateBalanceCheckoutWorkflowInput = {
  commission_id: string
  actor: CommissionActor
}

const createBalanceCheckoutStep = createStep(
  "create-balance-checkout",
  async (
    input: CreateBalanceCheckoutWorkflowInput,
    { container }
  ): Promise<StepResponse<ChargeCheckoutResult>> => {
    const result = await runChargeCheckout(container, input, BALANCE_CHECKOUT_POLICY)
    return new StepResponse(result)
  }
)

/**
 * Create the balance checkout for a commission (§9.6, §8.7.3 H8).
 *
 * Requires `balance_pending` (D1) and a deposit that is captured and settled
 * on its charge row. The amount is not the stored split blindly re-used: the
 * remaining balance is recomputed from the approved total minus the net
 * captured amount re-read through the linked Payment Collections, and a
 * recomputation that disagrees with the approved split is refused with
 * `PRICE_DRIFT` rather than charged. When the approved balance is zero the
 * workflow creates nothing and answers `NO_BALANCE_DUE` (D2). A repeat call
 * returns the existing charge, collection, cart and client secret (D3).
 *
 * No compensation: same reasoning as the deposit checkout — a stranded charge
 * is resumable and reconcilable, a rolled-back one is a lie.
 */
export const createBalanceCheckoutWorkflow = createWorkflow(
  "create-balance-checkout",
  (input: CreateBalanceCheckoutWorkflowInput) => {
    const result = createBalanceCheckoutStep(input)
    return new WorkflowResponse(result)
  }
)

export default createBalanceCheckoutWorkflow
