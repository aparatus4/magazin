import {
  StepResponse,
  createStep,
  createWorkflow,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"
import { emitEventStep } from "@medusajs/medusa/core-flows"

import {
  CommissionStatusSchema,
  isCommissionTransitionAllowed,
  type CommissionStatus,
} from "@forma/contracts/commission"

import { resolveCommissions } from "../../lib/commissions/container"
import { hasMatchingCustomerLink } from "../../lib/commissions/customer-link"
import { COMMISSION_STATUS_CHANGED_EVENT } from "../../lib/commissions/notifications/policy"
import { voidOpenCommissionChargesStep } from "./void-open-charges"
import type {
  CommissionActor,
  CommissionEventRow,
  CommissionRow,
} from "../../modules/commissions/service"

export type TransitionCommissionWorkflowInput = {
  id: string
  expected_status: CommissionStatus
  expected_aggregate_version: number
  to_status: CommissionStatus
  actor: CommissionActor
  /** Customer-visible message on the event (proof notes, reassurance). */
  reason?: string | null
  /** Staff-only note on the event; never part of the customer DTO. */
  private_note?: string | null
  /** Required for `proof_sent>approved` / `proof_sent>changes_requested`. */
  proof_revision?: number | null
}

const guardInputStep = createStep(
  "guard-commission-transition",
  async (input: TransitionCommissionWorkflowInput, { container }) => {
    if (!CommissionStatusSchema.safeParse(input.to_status).success) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Unknown target status")
    }
    // §8.7.3 G2: a customer's proof action needs the Module Link beside the
    // denormalised owner index. A dangling commission answers the same
    // not-found the Store API uses.
    if (input.actor.kind === "customer") {
      const service = resolveCommissions(container)
      const commission = await service
        .retrieveCommissionOrThrow(input.id)
        .catch(() => null)
      if (!commission || !(await hasMatchingCustomerLink(container, commission))) {
        throw new MedusaError(MedusaError.Types.NOT_FOUND, "COMMISSION_NOT_FOUND")
      }
    }
    if (!isCommissionTransitionAllowed(input.expected_status, input.to_status)) {
      throw new MedusaError(
        MedusaError.Types.CONFLICT,
        `ILLEGAL_TRANSITION ${input.expected_status}>${input.to_status}`
      )
    }
    if (!Number.isInteger(input.expected_aggregate_version) || input.expected_aggregate_version < 1) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "expected_aggregate_version must be a positive integer"
      )
    }
    return new StepResponse(true)
  }
)

const transitionStep = createStep(
  "transition-commission",
  async (input: TransitionCommissionWorkflowInput, { container }) => {
    const service = resolveCommissions(container)
    const result: { commission: CommissionRow; event: CommissionEventRow } =
      await service.transitionCommission({
        id: input.id,
        expected_status: input.expected_status,
        expected_aggregate_version: input.expected_aggregate_version,
        to_status: input.to_status,
        actor: input.actor,
        reason: input.reason ?? null,
        private_note: input.private_note ?? null,
        proof_revision: input.proof_revision ?? null,
      })
    return new StepResponse(result)
  }
)

/**
 * The single state-changing entry point exposed to API routes.
 *
 * There is deliberately no compensation: every transition appends an immutable
 * `CommissionEvent` and the forward edge is the record. Reversing a state would
 * need its own guarded edge and audit reason, not a silent rollback — a rolled
 * back production step is exactly what §8.7.3 G4 forbids.
 */
export const transitionCommissionWorkflow = createWorkflow(
  "transition-commission",
  (input: TransitionCommissionWorkflowInput) => {
    guardInputStep(input)
    const result = transitionStep(input)

    // D-5: a cancellation voids every charge that never captured money. The
    // step is a no-op for every other edge, and it runs after the status CAS so
    // the cancellation itself is never rolled back by a provider hiccup.
    voidOpenCommissionChargesStep({
      commission_id: result.commission.id,
      to_status: input.to_status,
      actor: input.actor,
    })

    // §9.6's stage emails. The event names the exact edge and the commission's
    // post-transition `aggregate_version`, which is what the subscriber uses as
    // the deduplication revision. `emitEventStep` fires only after commit.
    const statusEvent = transform({ result }, ({ result }) => ({
      commission_id: result.commission.id,
      from_status: result.event.from_status,
      to_status: result.event.to_status,
      revision: result.event.aggregate_version,
    }))
    emitEventStep({ eventName: COMMISSION_STATUS_CHANGED_EVENT, data: statusEvent })

    return new WorkflowResponse(result)
  }
)

export default transitionCommissionWorkflow
