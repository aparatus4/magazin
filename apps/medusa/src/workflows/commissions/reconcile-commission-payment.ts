import {
  StepResponse,
  createStep,
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "zod"

import type {
  CommissionChargeStatus,
  CommissionStatus,
} from "@forma/contracts/commission"
import type {
  CommissionChargeRow,
  CommissionActor,
} from "../../modules/commissions/service"
import { resolveCommissions } from "../../lib/commissions/container"
import {
  advanceCommissionAfterCapture,
  assertPaymentTruthActor,
  authorizationIsStale,
  evaluateCaptureTruth,
  latestRefundEventKey,
  logWarn,
  netCapturedMinor,
  PAYMENT_RECONCILIATION_WARN_CODES,
  readAuthorizationTimestamp,
  readPaymentTruth,
  refundedExposureMinor,
  resolveChargeByCollection,
  resolveCollectionByCharge,
} from "../../lib/commissions/payment-reconciliation"

/**
 * Single-charge payment reconciliation (§8.7.3 H2, §9.6 60-second job).
 *
 * The one entry point the future subscriber and the scheduled job will both
 * call, for exactly one charge or one payment collection. Same guards as the
 * strict capture path, but tolerant: it reports what Medusa's payment truth
 * says instead of failing on the expected intermediate states.
 *
 * - no captured payment → clean no-op (`action: "none"`);
 * - authorized but never captured → `awaiting_capture`, with the
 *   `COMMISSION_PAYMENT_AUTHORIZATION_STALE` warn once the authorization is
 *   older than `AUTHORIZATION_AGE_ALERT_MS` (default 24 hours);
 * - amount/currency mismatch, or a missing/ambiguous/inconsistent
 *   Charge↔Collection link → the charge is marked `mismatch` (D5) and
 *   production is not advanced;
 * - refunded or partially refunded → net captured is recomputed and the
 *   affected charge takes `payment_hold` with a `refund:<refund_id>` audit
 *   event (H7);
 * - a captured payment whose Commission transition is still pending retries
 *   only that guarded transition.
 *
 * A captured **balance** never ships on its own (D4): the charge is marked
 * captured and `COMMISSION_BALANCE_CAPTURED_AWAITING_STAFF` is logged.
 *
 * Idempotent: two calls in a row produce one capture event and no duplicate
 * rows, because every write is keyed by the Medusa payment identity.
 */

export const ReconcileCommissionPaymentInputSchema = z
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

export type ReconcileCommissionPaymentWorkflowInput = {
  charge_id?: string | null
  payment_collection_id?: string | null
  /**
   * The subscriber and the job act as the system; a finance/admin user may
   * trigger a manual reconciliation. Derived from the server context.
   */
  actor: CommissionActor
}

export type ReconcileAction =
  | "none"
  | "awaiting_capture"
  | "captured"
  | "mismatch"
  | "hold"
  | "unmapped"

export type ReconcileCommissionPaymentWorkflowOutput = {
  action: ReconcileAction
  charge_id: string | null
  charge_status: CommissionChargeStatus | null
  commission_id: string | null
  commission_status: CommissionStatus | null
  production_advanced: boolean
  warn_code: string | null
}

const guardInputStep = createStep(
  "guard-reconcile-commission-payment-input",
  async (input: ReconcileCommissionPaymentWorkflowInput) => {
    const parsed = ReconcileCommissionPaymentInputSchema.safeParse({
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

type ReconcileTarget =
  | { kind: "unmapped"; payment_collection_id: string }
  | {
      kind: "charges"
      charges: CommissionChargeRow[]
      payment_collection_id: string
      /** Set when every charge must be flagged instead of reconciled. */
      mismatch_reason: string | null
    }
  | { kind: "unattached"; charge: CommissionChargeRow }

const resolveTargetStep = createStep(
  "resolve-reconciliation-target",
  async (
    input: ReconcileCommissionPaymentWorkflowInput,
    { container }
  ): Promise<StepResponse<ReconcileTarget>> => {
    const service = resolveCommissions(container)

    if (input.charge_id) {
      const charge = await service.retrieveChargeOrThrow(input.charge_id)
      if (!charge.payment_collection_id) {
        // A charge that never reached checkout: nothing to reconcile yet.
        return new StepResponse({ kind: "unattached", charge })
      }
      const link = await resolveCollectionByCharge(container, charge)
      if (link.ok) {
        return new StepResponse({
          kind: "charges",
          charges: [charge],
          payment_collection_id: link.payment_collection_id,
          mismatch_reason: null,
        })
      }
      // The charge claims a collection the Module Link does not confirm —
      // fail closed into a mismatch, never a heuristic.
      return new StepResponse({
        kind: "charges",
        charges: [charge],
        payment_collection_id: charge.payment_collection_id,
        mismatch_reason: link.code,
      })
    }

    const paymentCollectionId = input.payment_collection_id as string
    const link = await resolveChargeByCollection(container, paymentCollectionId)
    if (!link.ok) {
      if (link.code === "LINK_MISSING") {
        // No charge is anchored to this collection at all.
        return new StepResponse({
          kind: "unmapped",
          payment_collection_id: paymentCollectionId,
        })
      }
      return new StepResponse({
        kind: "charges",
        charges: link.charges,
        payment_collection_id: paymentCollectionId,
        mismatch_reason: link.code,
      })
    }

    return new StepResponse({
      kind: "charges",
      charges: [link.charge],
      payment_collection_id: paymentCollectionId,
      mismatch_reason: null,
    })
  }
)

type ApplyReconciliationResult = {
  action: ReconcileAction
  charge_id: string | null
  charge_status: CommissionChargeStatus | null
  commission_id: string | null
  warn_code: string | null
  /** True when the guarded production transition should be retried. */
  advance_needed: boolean
  /** The claimed charge, when a transition may be pending. */
  charge: CommissionChargeRow | null
}

const applyReconciliationStep = createStep(
  "apply-payment-reconciliation",
  async (
    input: { actor: CommissionActor; target: ReconcileTarget },
    { container }
  ): Promise<StepResponse<ApplyReconciliationResult>> => {
    const service = resolveCommissions(container)

    if (input.target.kind === "unmapped") {
      logWarn(container, PAYMENT_RECONCILIATION_WARN_CODES.UNMAPPED_COLLECTION, {
        payment_collection_id: input.target.payment_collection_id,
      })
      return new StepResponse({
        action: "unmapped",
        charge_id: null,
        charge_status: null,
        commission_id: null,
        warn_code: PAYMENT_RECONCILIATION_WARN_CODES.UNMAPPED_COLLECTION,
        advance_needed: false,
        charge: null,
      })
    }

    if (input.target.kind === "unattached") {
      return new StepResponse({
        action: "none",
        charge_id: input.target.charge.id,
        charge_status: input.target.charge.status,
        commission_id: input.target.charge.commission_id,
        warn_code: null,
        advance_needed: false,
        charge: input.target.charge,
      })
    }

    const { charges, payment_collection_id: paymentCollectionId } = input.target

    // D5: link-level corruption flags every charge it touches, idempotently.
    if (input.target.mismatch_reason) {
      for (const charge of charges) {
        await service.flagChargeMismatch({
          charge_id: charge.id,
          reason_code: input.target.mismatch_reason,
          actor: input.actor,
        })
      }
      const flagged = charges[0]
      return new StepResponse({
        action: "mismatch",
        charge_id: flagged.id,
        charge_status: "mismatch",
        commission_id: flagged.commission_id,
        warn_code: null,
        advance_needed: false,
        charge: null,
      })
    }

    const charge = charges[0]
    const truth = await readPaymentTruth(container, paymentCollectionId)
    if (!truth) {
      await service.flagChargeMismatch({
        charge_id: charge.id,
        reason_code: "PAYMENT_COLLECTION_NOT_FOUND",
        actor: input.actor,
      })
      return new StepResponse({
        action: "mismatch",
        charge_id: charge.id,
        charge_status: "mismatch",
        commission_id: charge.commission_id,
        warn_code: null,
        advance_needed: false,
        charge: null,
      })
    }

    // Refunds are checked before the capture guard: a refund against an
    // already-claimed charge must become a hold, not a re-claim (H7).
    if (refundedExposureMinor(truth) > 0) {
      const refundKey = latestRefundEventKey(truth)
      if (["captured", "partially_refunded", "refunded"].includes(charge.status)) {
        const applied = await service.applyChargeRefundState({
          charge_id: charge.id,
          net_captured_minor: netCapturedMinor(truth),
          refund_event_key: refundKey,
          actor: input.actor,
        })
        return new StepResponse({
          action: "hold",
          charge_id: applied.charge.id,
          charge_status: applied.charge.status,
          commission_id: applied.charge.commission_id,
          warn_code: null,
          advance_needed: false,
          charge: null,
        })
      }
      // Captured funds moved back out before the charge was ever claimed —
      // not a state this path can represent, so it fails closed.
      await service.flagChargeMismatch({
        charge_id: charge.id,
        reason_code: "PAYMENT_REFUNDED",
        actor: input.actor,
      })
      return new StepResponse({
        action: "mismatch",
        charge_id: charge.id,
        charge_status: "mismatch",
        commission_id: charge.commission_id,
        warn_code: null,
        advance_needed: false,
        charge: null,
      })
    }

    const commission = await service.retrieveCommissionOrThrow(
      charge.commission_id
    )
    const verdict = evaluateCaptureTruth({ truth, charge, commission })

    if (charge.status === "mismatch") {
      // Already flagged: only finance may resolve it, so this path reports.
      return new StepResponse({
        action: "mismatch",
        charge_id: charge.id,
        charge_status: charge.status,
        commission_id: charge.commission_id,
        warn_code: null,
        advance_needed: false,
        charge: null,
      })
    }

    if (["canceled", "expired", "mismatch_resolved"].includes(charge.status)) {
      return new StepResponse({
        action: "none",
        charge_id: charge.id,
        charge_status: charge.status,
        commission_id: charge.commission_id,
        warn_code: null,
        advance_needed: false,
        charge: null,
      })
    }

    if (verdict.ok) {
      if (charge.status === "captured") {
        if (charge.payment_id !== verdict.payment.id) {
          // The claim was recorded against another payment identity: the
          // collection's truth and the charge no longer describe the same
          // money, which is exactly what `mismatch` exists for.
          await service.flagChargeMismatch({
            charge_id: charge.id,
            reason_code: "CAPTURE_PAYMENT_MISMATCH",
            actor: input.actor,
          })
          return new StepResponse({
            action: "mismatch",
            charge_id: charge.id,
            charge_status: "mismatch",
            commission_id: charge.commission_id,
            warn_code: null,
            advance_needed: false,
            charge: null,
          })
        }
        // Already claimed: the only remaining job is the guarded transition.
        return new StepResponse({
          action: "captured",
          charge_id: charge.id,
          charge_status: charge.status,
          commission_id: charge.commission_id,
          warn_code: null,
          advance_needed: true,
          charge,
        })
      }
      const claimed = await service.claimChargeCapture({
        charge_id: charge.id,
        payment_collection_id: paymentCollectionId,
        payment_id: verdict.payment.id,
        provider_payment_id: verdict.payment.provider_id ?? null,
        amount_minor: verdict.captured_minor,
        currency_code: charge.currency_code,
        // D6: derived from the Medusa capture identity, never a Stripe id.
        payment_event_key: `capture:${verdict.capture_id}`,
        actor: input.actor,
      })
      return new StepResponse({
        action: "captured",
        charge_id: claimed.charge.id,
        charge_status: claimed.charge.status,
        commission_id: claimed.charge.commission_id,
        warn_code: null,
        advance_needed: true,
        charge: claimed.charge,
      })
    }

    switch (verdict.code) {
      case "AWAITING_CAPTURE": {
        let warnCode: string | null = null
        const authorizedAt = await readAuthorizationTimestamp(
          container,
          paymentCollectionId
        )
        if (authorizationIsStale(authorizedAt)) {
          warnCode = PAYMENT_RECONCILIATION_WARN_CODES.AUTHORIZATION_STALE
          logWarn(container, warnCode, {
            charge_id: charge.id,
            payment_collection_id: paymentCollectionId,
          })
        } else if (authorizedAt === null) {
          // Unknown age: there is a live uncaptured payment but no readable
          // authorization timestamp. Report it (the reader already logged the
          // cause once) and never infer freshness or staleness from it.
          warnCode = PAYMENT_RECONCILIATION_WARN_CODES.AUTHORIZATION_UNKNOWN
        }
        return new StepResponse({
          action: "awaiting_capture",
          charge_id: charge.id,
          charge_status: charge.status,
          commission_id: charge.commission_id,
          warn_code: warnCode,
          advance_needed: false,
          charge: null,
        })
      }
      case "PAYMENT_NOT_CAPTURED":
        // Nothing has been authorized or captured yet: a clean no-op.
        return new StepResponse({
          action: "none",
          charge_id: charge.id,
          charge_status: charge.status,
          commission_id: charge.commission_id,
          warn_code: null,
          advance_needed: false,
          charge: null,
        })
      case "PAYMENT_HOLD":
        // A hold or dispute is already on record; the reconciler reports it
        // and never clears it — only a finance/admin workflow may.
        return new StepResponse({
          action: "hold",
          charge_id: charge.id,
          charge_status: charge.status,
          commission_id: charge.commission_id,
          warn_code: null,
          advance_needed: false,
          charge: null,
        })
      default:
        // AMOUNT_MISMATCH, CURRENCY_MISMATCH, AMBIGUOUS_PAYMENT,
        // CHARGE_COLLECTION_MISMATCH: fail closed into a mismatch (D5).
        await service.flagChargeMismatch({
          charge_id: charge.id,
          reason_code: verdict.code,
          actor: input.actor,
        })
        return new StepResponse({
          action: "mismatch",
          charge_id: charge.id,
          charge_status: "mismatch",
          commission_id: charge.commission_id,
          warn_code: null,
          advance_needed: false,
          charge: null,
        })
    }
  }
)

const advanceProductionStep = createStep(
  "advance-commission-after-reconciliation",
  async (
    input: {
      charge: CommissionChargeRow | null
      advance_needed: boolean
      base_warn_code: string | null
    },
    { container }
  ): Promise<
    StepResponse<{
      advanced: boolean
      commission_status: CommissionStatus | null
      warn_code: string | null
    }>
  > => {
    if (!input.advance_needed || !input.charge) {
      return new StepResponse({
        advanced: false,
        commission_status: null,
        warn_code: input.base_warn_code,
      })
    }
    // Retries only the guarded transition, with the freshly re-read expected
    // version; a stale CAS retries exactly once and otherwise waits for the
    // next tick. The claim itself is never re-run and state never regresses.
    const result = await advanceCommissionAfterCapture(container, input.charge)
    return new StepResponse({
      advanced: result.advanced,
      commission_status: result.commission_status,
      warn_code: result.warn_code ?? input.base_warn_code,
    })
  }
)

export const reconcileCommissionPaymentWorkflow = createWorkflow(
  "reconcile-commission-payment",
  (input: ReconcileCommissionPaymentWorkflowInput) => {
    guardInputStep(input)
    const target = resolveTargetStep(input)
    const applied = applyReconciliationStep({ actor: input.actor, target })
    const advanced = advanceProductionStep({
      charge: applied.charge,
      advance_needed: applied.advance_needed,
      base_warn_code: applied.warn_code,
    })

    return new WorkflowResponse({
      action: applied.action,
      charge_id: applied.charge_id,
      charge_status: applied.charge_status,
      commission_id: applied.commission_id,
      commission_status: advanced.commission_status,
      production_advanced: advanced.advanced,
      warn_code: advanced.warn_code,
    } satisfies ReconcileCommissionPaymentWorkflowOutput)
  }
)

export default reconcileCommissionPaymentWorkflow
