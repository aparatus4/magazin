import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"

import { resolveCommissions } from "../../lib/commissions/container"
import { resolveStaffAccess } from "../../lib/staff-access/container"
import type {
  CommissionActor,
  CommissionEventRow,
  CommissionRow,
} from "../../modules/commissions/service"

export type AssignCommissionWorkflowInput = {
  id: string
  /** `null` clears the assignment. */
  assigned_user_id: string | null
  expected_aggregate_version: number
  actor: CommissionActor
  reason?: string | null
}

const guardInputStep = createStep(
  "guard-assign-commission",
  async (input: AssignCommissionWorkflowInput) => {
    if (input.actor.kind !== "user") {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ACTOR")
    }
    if (
      !input.actor.roles.includes("ops") &&
      !input.actor.roles.includes("admin")
    ) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ROLE")
    }
    if (
      !Number.isInteger(input.expected_aggregate_version) ||
      input.expected_aggregate_version < 1
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "expected_aggregate_version must be a positive integer"
      )
    }
    if (input.assigned_user_id !== null) {
      if (
        typeof input.assigned_user_id !== "string" ||
        input.assigned_user_id.trim().length === 0
      ) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "INVALID_ASSIGNEE"
        )
      }
    }
    return new StepResponse(true)
  }
)

/**
 * The assignee must actually be able to act on what they are given.
 *
 * Assigning a commission to a user with no `artist` role produces a queue item
 * nobody can advance, so the grant is checked here, at assignment time, and
 * answered with a clear 400 instead of a silently stuck commission. `admin`
 * qualifies because it may do everything.
 */
const assertAssigneeEligibleStep = createStep(
  "assert-assignee-eligible",
  async (input: AssignCommissionWorkflowInput, { container }) => {
    if (input.assigned_user_id === null) return new StepResponse(true)

    const staffAccess = resolveStaffAccess(container)
    const roles = await staffAccess.listActiveRoles(input.assigned_user_id)
    if (!roles.includes("artist") && !roles.includes("admin")) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "ASSIGNEE_NOT_ELIGIBLE"
      )
    }
    return new StepResponse(true)
  }
)

const assignStep = createStep(
  "assign-commission",
  async (input: AssignCommissionWorkflowInput, { container }) => {
    const service = resolveCommissions(container)
    const result: {
      commission: CommissionRow
      event: CommissionEventRow | null
    } = await service.assignCommission({
      id: input.id,
      assigned_user_id: input.assigned_user_id,
      expected_aggregate_version: input.expected_aggregate_version,
      actor: input.actor,
      reason: input.reason ?? null,
    })
    return new StepResponse(result)
  }
)

/**
 * Staff assignment (§9.6 Admin API). No compensation: clearing or moving an
 * assignment is itself a guarded, audited edit with its own event, so a silent
 * rollback would leave the trail disagreeing with the row.
 */
export const assignCommissionWorkflow = createWorkflow(
  "assign-commission",
  (input: AssignCommissionWorkflowInput) => {
    guardInputStep(input)
    assertAssigneeEligibleStep(input)
    const result = assignStep(input)
    return new WorkflowResponse(result)
  }
)

export default assignCommissionWorkflow
