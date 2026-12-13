import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

import type { CommissionStatus } from "@forma/contracts/commission"

import { resolveCommissions } from "../../lib/commissions/container"
import type {
  CommissionActor,
  CommissionRow,
} from "../../modules/commissions/service"

export type CreateProofRevisionWorkflowInput = {
  id: string
  expected_status: CommissionStatus
  expected_aggregate_version: number
  asset_id: string
  actor: CommissionActor
}

const guardStep = createStep(
  "guard-proof-revision",
  async (input: CreateProofRevisionWorkflowInput) => {
    if (input.actor.kind !== "user") {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "Only staff can send a proof"
      )
    }
    if (
      !input.actor.roles.includes("artist") &&
      !input.actor.roles.includes("admin")
    ) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ROLE")
    }
    if (!["sculpting", "changes_requested"].includes(input.expected_status)) {
      throw new MedusaError(
        MedusaError.Types.CONFLICT,
        "PROOF_NOT_ALLOWED"
      )
    }
    return new StepResponse(true)
  }
)

const createRevisionStep = createStep(
  "create-commission-proof-revision",
  async (input: CreateProofRevisionWorkflowInput, { container }) => {
    const service = resolveCommissions(container)
    // One transaction: bump `proof_revision`, bind the asset to it, move to
    // `proof_sent` and append the event. A customer holding the previous
    // revision now fails its approval CAS instead of approving this proof.
    const result: { commission: CommissionRow; proof_revision: number } =
      await service.createProofRevision({
        id: input.id,
        expected_status: input.expected_status,
        expected_aggregate_version: input.expected_aggregate_version,
        asset_id: input.asset_id,
        actor: input.actor,
      })
    return new StepResponse(result)
  }
)

export const createProofRevisionWorkflow = createWorkflow(
  "create-commission-proof-revision",
  (input: CreateProofRevisionWorkflowInput) => {
    guardStep(input)
    const result = createRevisionStep(input)
    return new WorkflowResponse(result)
  }
)

export default createProofRevisionWorkflow
