import {
  StepResponse,
  createStep,
  createWorkflow,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"
import { emitEventStep } from "@medusajs/medusa/core-flows"
import { z } from "zod"

import type { CommissionChargeStatus } from "@forma/contracts/commission"
import { COMMISSION_PAYMENT_CAPTURED_EVENT } from "../../lib/analytics/policy"
import type {
  CommissionChargeRow,
  CommissionActor,
} from "../../modules/commissions/service"
import type { CommissionStatus } from "@forma/contracts/commission"
import { resolveCommissions } from "../../lib/commissions/container"
import {
  advanceCommissionAfterCapture,
  assertPaymentTruthActor,
  evaluateCaptureTruth,
  readPaymentTruth,
  resolveChargeByCollection,
  resolveCollectionByCharge,
  type ProductionAdvanceResult,
} from "../../lib/commissions/payment-reconciliation"

/**
 * Record a captured payment against a commission charge (§8.7.3 H4/H5).
 *
 * The strict half of the shared capture path. A `payment.captured` wake-up —
 * or a finance/admin confirmation — may only record what Medusa's own
 * Payment state already says: `Payment.captured_at` non-null, the captured
 * amount equal to `charge.amount_minor`, zero refunded, matching currency,
 * no hold. The input is an identifier plus the actor, exactly one of a charge
 * id or a payment collection id; the collection resolves to exactly one
 * CommissionCharge through the Module Link and anything else fails closed.
 *
 * An authorized-but-uncaptured payment stays unpaid. No browser redirect or
 * event payload can satisfy the guard.
 */

export const RecordPaymentCapturedInputSchema = z
  .object({
    charge_id: z.string().trim().min(1).max(128).nullish(),
    payment_collection_id: z.string().trim().min(1).max(128).nullish(),
  })
  .strict()
  .refine((value) => {
    const hasCharge = value.charge_id !== undefined && value.charge_id !== null
    const hasCollection =
      value.payment_collection_id !== undefined &&
      value.payment_collection_id !== null
    return hasCharge !== hasCollection
  }, {
    message: "exactly one of charge_id or payment_collection_id is required",
  })

export type RecordPaymentCapturedWorkflowInput = {
  charge_id?: string | null
  payment_collection_id?: string | null
  /**
   * Derived from the server context, never from a request body: the
   * subscriber and the reconciler job act as the system; a finance/admin
   * user may run the same confirmation manually.
   */
  actor: CommissionActor
}

export type RecordPaymentCapturedWorkflowOutput = {
  charge_id: string
  charge_status: CommissionChargeStatus
  already_claimed: boolean
  commission_id: string
  commission_status: CommissionStatus
  /** True when the guarded `deposit_pending → sculpting` edge ran here. */
  production_advanced: boolean
  warn_code: string | null
}

const guardInputStep = createStep(
  "guard-record-payment-captured-input",
  async (input: RecordPaymentCapturedWorkflowInput) => {
    const parsed = RecordPaymentCapturedInputSchema.safeParse({
      charge_id: input.charge_id ?? null,
      payment_collection_id: input.payment_collection_id ?? null,
    })
    if (!parsed.success) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "INVALID_INPUT: exactly one of charge_id or payment_collection_id is required"
      )
    }
    assertPaymentTruthActor(input.actor)
    return new StepResponse(true)
  }
)

type ResolvedCharge = {
  charge: CommissionChargeRow
  payment_collection_id: string
}

const resolveChargeStep = createStep(
  "resolve-commission-charge",
  async (
    input: RecordPaymentCapturedWorkflowInput,
    { container }
  ): Promise<StepResponse<ResolvedCharge>> => {
    const service = resolveCommissions(container)

    if (input.charge_id) {
      const charge = await service.retrieveChargeOrThrow(input.charge_id)
      const link = await resolveCollectionByCharge(container, charge)
      if (!link.ok) {
        // The charge's payment anchor must be the Module Link row, and it
        // must agree with the charge's own mapping column.
        throw new MedusaError(MedusaError.Types.CONFLICT, link.code)
      }
      return new StepResponse({
        charge,
        payment_collection_id: link.payment_collection_id,
      })
    }

    const paymentCollectionId = input.payment_collection_id as string
    const link = await resolveChargeByCollection(container, paymentCollectionId)
    if (!link.ok) {
      // Missing or ambiguous anchor: never guess which charge was paid.
      throw new MedusaError(MedusaError.Types.CONFLICT, link.code)
    }
    return new StepResponse({
      charge: link.charge,
      payment_collection_id: paymentCollectionId,
    })
  }
)

const claimCaptureStep = createStep(
  "claim-charge-capture",
  async (
    input: {
      actor: CommissionActor
      charge: CommissionChargeRow
      payment_collection_id: string
    },
    { container }
  ): Promise<
    StepResponse<{ charge: CommissionChargeRow; already_claimed: boolean }>
  > => {
    const service = resolveCommissions(container)

    const truth = await readPaymentTruth(container, input.payment_collection_id)
    if (!truth) {
      throw new MedusaError(
        MedusaError.Types.NOT_FOUND,
        "PAYMENT_COLLECTION_NOT_FOUND"
      )
    }

    const commission = await service.retrieveCommissionOrThrow(
      input.charge.commission_id
    )
    const verdict = evaluateCaptureTruth({
      truth,
      charge: input.charge,
      commission,
    })

    if (input.charge.status === "captured") {
      // A replay: the claim is already the recorded result (H5). The live
      // payment identity must still be the one the charge was claimed
      // against — a different payment behind the same collection is an
      // inconsistency, not a replay. Later refunds or holds are new events
      // for the reconciler; they do not change this record.
      const live = truth.payments.filter(
        (payment) => payment.canceled_at === null
      )
      if (live.length === 1 && live[0].id === input.charge.payment_id) {
        return new StepResponse({
          charge: input.charge,
          already_claimed: true,
        })
      }
      throw new MedusaError(
        MedusaError.Types.CONFLICT,
        "CHARGE_ALREADY_CAPTURED"
      )
    }

    if (!verdict.ok) {
      // Fail closed with the stable H4 reason code.
      throw new MedusaError(MedusaError.Types.CONFLICT, verdict.code)
    }

    const claimed = await service.claimChargeCapture({
      charge_id: input.charge.id,
      payment_collection_id: input.payment_collection_id,
      payment_id: verdict.payment.id,
      provider_payment_id: verdict.payment.provider_id ?? null,
      amount_minor: verdict.captured_minor,
      currency_code: input.charge.currency_code,
      // D6: derived from the Medusa capture identity, never a Stripe event id.
      payment_event_key: `capture:${verdict.capture_id}`,
      actor: input.actor,
    })

    return new StepResponse({
      charge: claimed.charge,
      already_claimed: claimed.alreadyClaimed,
    })
  }
)

const advanceProductionStep = createStep(
  "advance-commission-after-capture",
  async (
    input: { charge: CommissionChargeRow },
    { container }
  ): Promise<StepResponse<ProductionAdvanceResult>> => {
    // Only after a successful claim may the guarded transition run. A stale
    // CAS retries once with a re-read version; if it cannot land, the claim
    // stays recorded and the reconciler finishes the edge on its next tick.
    const result = await advanceCommissionAfterCapture(container, input.charge)
    return new StepResponse(result)
  }
)

export const recordPaymentCapturedWorkflow = createWorkflow(
  "record-payment-captured",
  (input: RecordPaymentCapturedWorkflowInput) => {
    guardInputStep(input)
    const resolved = resolveChargeStep(input)
    const claimed = claimCaptureStep({
      actor: input.actor,
      charge: resolved.charge,
      payment_collection_id: resolved.payment_collection_id,
    })
    const advanced = advanceProductionStep({ charge: claimed.charge })

    // §9.6 item 2341 (D-42): the deposit and balance transitions of the portrait
    // funnel are reported from the capture — the one claim the CAS lets a caller
    // win, so a replay cannot double-count a payment. `emitEventStep` releases
    // the event only after this workflow commits.
    const capturedEvent = transform({ claimed }, ({ claimed }) => ({
      commission_id: claimed.charge.commission_id,
      charge_id: claimed.charge.id,
      purpose: claimed.charge.purpose,
      first_claim: !claimed.already_claimed,
    }))
    emitEventStep({
      eventName: COMMISSION_PAYMENT_CAPTURED_EVENT,
      data: capturedEvent,
    })

    return new WorkflowResponse({
      charge_id: claimed.charge.id,
      charge_status: claimed.charge.status,
      already_claimed: claimed.already_claimed,
      commission_id: claimed.charge.commission_id,
      commission_status: advanced.commission_status,
      production_advanced: advanced.advanced,
      warn_code: advanced.warn_code,
    } satisfies RecordPaymentCapturedWorkflowOutput)
  }
)

export default recordPaymentCapturedWorkflow
