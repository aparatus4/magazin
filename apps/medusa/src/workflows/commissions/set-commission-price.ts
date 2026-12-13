import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

import {
  SetCommissionPriceSchema,
  type SetCommissionPriceInput,
} from "@forma/contracts/commission"

import { resolveCommissions } from "../../lib/commissions/container"
import { snapshotSha256 } from "../../lib/commissions/snapshot"
import type {
  CommissionActor,
  CommissionRow,
} from "../../modules/commissions/service"

export type SetCommissionPriceWorkflowInput = SetCommissionPriceInput & {
  id: string
  actor: CommissionActor
}

const validatePriceStep = createStep(
  "validate-commission-price",
  async (input: SetCommissionPriceWorkflowInput) => {
    const parsed = SetCommissionPriceSchema.safeParse({
      expected_aggregate_version: input.expected_aggregate_version,
      snapshot: input.snapshot,
    })
    if (!parsed.success) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Invalid price snapshot: ${parsed.error.issues
          .map((issue) => `${issue.path.join(".")} ${issue.message}`)
          .join("; ")}`
      )
    }
    if (input.actor.kind !== "user") {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "Only staff can set a commission price"
      )
    }
    if (
      !input.actor.roles.includes("finance") &&
      !input.actor.roles.includes("admin")
    ) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ROLE")
    }
    return new StepResponse(parsed.data)
  }
)

const setPriceStep = createStep(
  "set-commission-price",
  async (input: SetCommissionPriceWorkflowInput, { container }) => {
    const service = resolveCommissions(container)
    const snapshot = input.snapshot
    const commission: CommissionRow = await service.setCommissionPrice({
      id: input.id,
      expected_aggregate_version: input.expected_aggregate_version,
      snapshot,
      // Hashed once, here: the row keeps both the canonical JSON and its digest,
      // so a later reader can prove the snapshot was not edited in place.
      snapshot_sha256: snapshotSha256(snapshot),
      actor: input.actor,
    })
    return new StepResponse(commission)
  }
)

/**
 * Finance/admin only, compare-and-set against `expected_aggregate_version`, and
 * the split must add up (`deposit + balance === total`, enforced by the
 * contract and again by the service). The snapshot is immutable once written:
 * a re-price is a new version with a new hash and its own event.
 */
export const setCommissionPriceWorkflow = createWorkflow(
  "set-commission-price",
  (input: SetCommissionPriceWorkflowInput) => {
    validatePriceStep(input)
    const commission = setPriceStep(input)
    return new WorkflowResponse(commission)
  }
)

export default setCommissionPriceWorkflow
