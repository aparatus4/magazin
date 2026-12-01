import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

import {
  ApproveProofSchema,
  type ApproveProofInput,
} from "@forma/contracts/commission"

import { resolveCommissions } from "../../lib/commissions/container"
import type {
  CommissionActor,
  CommissionRow,
} from "../../modules/commissions/service"

export type ApproveProofWorkflowInput = ApproveProofInput & {
  id: string
  actor: CommissionActor
}

const validateApprovalStep = createStep(
  "validate-proof-approval",
  async (input: ApproveProofWorkflowInput) => {
    const parsed = ApproveProofSchema.safeParse({
      expected_aggregate_version: input.expected_aggregate_version,
      proof_revision: input.proof_revision,
    })
    if (!parsed.success) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Invalid proof approval")
    }
    if (input.actor.kind !== "customer") {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "Only the owning customer can approve a proof"
      )
    }
    return new StepResponse(parsed.data)
  }
)

const approveStep = createStep(
  "approve-commission-proof",
  async (input: ApproveProofWorkflowInput, { container }) => {
    const service = resolveCommissions(container)
    // The customer's own revision must still be the current one: the service
    // compares `proof_revision` inside the same CAS as the status, so a
    // replacement proof invalidates this approval instead of approving the
    // wrong sculpture (§8.7.3 G5).
    const result: { commission: CommissionRow } = await service.transitionCommission({
      id: input.id,
      expected_status: "proof_sent",
      expected_aggregate_version: input.expected_aggregate_version,
      to_status: "approved",
      actor: input.actor,
      proof_revision: input.proof_revision,
    })
    return new StepResponse(result)
  }
)

export const approveProofWorkflow = createWorkflow(
  "approve-commission-proof",
  (input: ApproveProofWorkflowInput) => {
    validateApprovalStep(input)
    const result = approveStep(input)
    return new WorkflowResponse(result)
  }
)

export default approveProofWorkflow
