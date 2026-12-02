import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

import { COMMISSION_TERMINAL_STATUSES } from "@forma/contracts/commission"

import { resolveCommissions } from "../../lib/commissions/container"
import {
  CANCELLATION_POLICY_APPROVED,
  type CommissionActor,
} from "../../modules/commissions/service"
import { voidOpenCommissionChargesStep } from "./void-open-charges"

export type CancelCommissionWorkflowInput = {
  id: string
  expected_status: string
  expected_aggregate_version: number
  actor: CommissionActor
  reason: string
}

const guardCancellationStep = createStep(
  "guard-commission-cancellation",
  async (input: CancelCommissionWorkflowInput) => {
    if (!CANCELLATION_POLICY_APPROVED) {
      // §9.6: cancellation never implies an automatic refund, and the
      // commercial window/refund handling is still an open decision (§11).
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "CANCELLATION_POLICY_UNDECIDED"
      )
    }
    if (input.actor.kind !== "user") {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "Cancellation is a staff action"
      )
    }
    if (
      !input.actor.roles.includes("finance") &&
      !input.actor.roles.includes("admin")
    ) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ROLE")
    }
    if (
      (COMMISSION_TERMINAL_STATUSES as readonly string[]).includes(
        input.expected_status
      )
    ) {
      throw new MedusaError(MedusaError.Types.CONFLICT, "ALREADY_TERMINAL")
    }
    if (!input.reason?.trim()) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "A cancellation reason is required"
      )
    }
    return new StepResponse(true)
  }
)

const cancelStep = createStep(
  "cancel-commission",
  async (input: CancelCommissionWorkflowInput, { container }) => {
    const service = resolveCommissions(container)
    return new StepResponse(
      await service.transitionCommission({
        id: input.id,
        expected_status: input.expected_status as never,
        expected_aggregate_version: input.expected_aggregate_version,
        to_status: "cancelled",
        actor: input.actor,
        reason: input.reason,
      })
    )
  }
)

/**
 * Disabled until the cancellation/refund policy is recorded (§11). The workflow
 * exists so the Admin board can render the action as unavailable, and so
 * enabling it later is a policy flag plus the refund workflow it needs — not a
 * new code path written under time pressure.
 */
export const cancelCommissionWorkflow = createWorkflow(
  "cancel-commission",
  (input: CancelCommissionWorkflowInput) => {
    guardCancellationStep(input)
    const result = cancelStep(input)
    voidOpenCommissionChargesStep({
      commission_id: result.commission.id,
      to_status: "cancelled",
      actor: input.actor,
    })
    return new WorkflowResponse(result)
  }
)

export default cancelCommissionWorkflow
