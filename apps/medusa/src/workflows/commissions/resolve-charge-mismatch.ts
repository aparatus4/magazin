import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "zod"

import type {
  CommissionChargeRow,
  CommissionActor,
} from "../../modules/commissions/service"
import { resolveCommissions } from "../../lib/commissions/container"
import {
  evaluateMismatchExposure,
  readPaymentTruth,
  resolveCollectionByCharge,
} from "../../lib/commissions/payment-reconciliation"

/**
 * Finance/admin mismatch resolution (§8.7.3 H6, D5).
 *
 * The only path that moves a charge out of `mismatch`. It requires a
 * finance/admin **user** — a system actor can never resolve a mismatch, and
 * neither can any other role — re-reads the provider-backed Medusa state for
 * the charge's Payment Collection, and refuses while any captured or
 * outstanding exposure remains, unless the funds were returned in full (a
 * completed refund) or the payment was voided/canceled.
 *
 * Only then does the charge move to `mismatch_resolved` with
 * `mismatch_resolved_at` and an appended audit event — in one transaction —
 * and because the active-charge unique index excludes `mismatch_resolved`,
 * a corrected charge may then be created for the same purpose.
 */

export const ResolveChargeMismatchInputSchema = z
  .object({
    charge_id: z.string().trim().min(1).max(128),
    note: z.string().trim().min(1).max(500).nullish(),
  })
  .strict()

export type ResolveChargeMismatchWorkflowInput = {
  charge_id: string
  /** Staff accountability note; recorded on the audit event. */
  note?: string | null
  /** Must be a finance/admin user. Derived from the authenticated context. */
  actor: CommissionActor
}

export type ResolveChargeMismatchWorkflowOutput = {
  charge_id: string
  charge_status: "mismatch_resolved"
  mismatch_resolved_at: string
  commission_id: string
  /** The provider-backed exposure that had to be zero before resolving. */
  net_captured_minor: number
}

const guardInputStep = createStep(
  "guard-resolve-charge-mismatch-input",
  async (input: ResolveChargeMismatchWorkflowInput) => {
    const parsed = ResolveChargeMismatchInputSchema.safeParse({
      charge_id: input.charge_id,
      note: input.note ?? null,
    })
    if (!parsed.success) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "INVALID_INPUT: charge_id is required, note is at most 500 characters"
      )
    }
    if (input.actor.kind !== "user") {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FINANCE_ONLY")
    }
    if (
      !input.actor.roles.includes("finance") &&
      !input.actor.roles.includes("admin")
    ) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FINANCE_ONLY")
    }
    return new StepResponse(true)
  }
)

const resolveMismatchStep = createStep(
  "resolve-charge-mismatch",
  async (
    input: ResolveChargeMismatchWorkflowInput,
    { container }
  ): Promise<StepResponse<ResolveChargeMismatchWorkflowOutput>> => {
    const service = resolveCommissions(container)

    const charge: CommissionChargeRow = await service.retrieveChargeOrThrow(
      input.charge_id
    )
    if (charge.status !== "mismatch") {
      throw new MedusaError(MedusaError.Types.CONFLICT, "NOT_MISMATCH")
    }

    // Re-read the provider-backed truth through the charge's own anchor. A
    // charge with no Payment Collection cannot be verified, so it refuses.
    const link = await resolveCollectionByCharge(container, charge)
    const paymentCollectionId = link.ok ? link.payment_collection_id : null
    const truth = paymentCollectionId
      ? await readPaymentTruth(container, paymentCollectionId)
      : null

    const exposure = evaluateMismatchExposure(truth)
    if (!exposure.exposure_free) {
      throw new MedusaError(
        MedusaError.Types.CONFLICT,
        "EXPOSURE_REMAINS"
      )
    }

    // The CAS refuses NOT_MISMATCH on any concurrent change, appends the
    // audit event, and records `mismatch_resolved_at` — one transaction.
    const resolved = await service.resolveChargeMismatch({
      charge_id: charge.id,
      note: input.note ?? null,
      actor: input.actor,
    })

    return new StepResponse({
      charge_id: resolved.id,
      charge_status: "mismatch_resolved",
      mismatch_resolved_at: resolved.mismatch_resolved_at
        ? new Date(resolved.mismatch_resolved_at).toISOString()
        : new Date().toISOString(),
      commission_id: resolved.commission_id,
      net_captured_minor: exposure.net_captured_minor,
    } satisfies ResolveChargeMismatchWorkflowOutput)
  }
)

export const resolveChargeMismatchWorkflow = createWorkflow(
  "resolve-charge-mismatch",
  (input: ResolveChargeMismatchWorkflowInput) => {
    guardInputStep(input)
    const resolved = resolveMismatchStep(input)
    return new WorkflowResponse(resolved)
  }
)

export default resolveChargeMismatchWorkflow
