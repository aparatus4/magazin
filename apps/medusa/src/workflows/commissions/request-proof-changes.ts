import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

import {
  RequestProofChangesSchema,
  type RequestProofChangesInput,
} from "@forma/contracts/commission"

import { resolveCommissions } from "../../lib/commissions/container"
import type { CommissionActor } from "../../modules/commissions/service"

export type RequestProofChangesWorkflowInput = RequestProofChangesInput & {
  id: string
  actor: CommissionActor
}

const validateStep = createStep(
  "validate-proof-change-request",
  async (input: RequestProofChangesWorkflowInput) => {
    const parsed = RequestProofChangesSchema.safeParse({
      expected_aggregate_version: input.expected_aggregate_version,
      proof_revision: input.proof_revision,
      message: input.message,
    })
    if (!parsed.success) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Invalid proof change request"
      )
    }
    if (input.actor.kind !== "customer") {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "Only the owning customer can request proof changes"
      )
    }
    return new StepResponse(parsed.data)
  }
)

const requestChangesStep = createStep(
  "request-commission-proof-changes",
  async (input: RequestProofChangesWorkflowInput, { container }) => {
    const service = resolveCommissions(container)
    return new StepResponse(
      await service.transitionCommission({
        id: input.id,
        expected_status: "proof_sent",
        expected_aggregate_version: input.expected_aggregate_version,
        to_status: "changes_requested",
        actor: input.actor,
        reason: input.message,
        proof_revision: input.proof_revision,
      })
    )
  }
)

export const requestProofChangesWorkflow = createWorkflow(
  "request-commission-proof-changes",
  (input: RequestProofChangesWorkflowInput) => {
    validateStep(input)
    const result = requestChangesStep(input)
    return new WorkflowResponse(result)
  }
)

export default requestProofChangesWorkflow
