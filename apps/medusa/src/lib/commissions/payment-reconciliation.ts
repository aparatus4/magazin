import type { MedusaContainer } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils"
import { fromMedusaAmount } from "@forma/contracts/money"

import type {
  CommissionActor,
  CommissionChargeRow,
  CommissionRow,
} from "../../modules/commissions/service"
import { resolveCommissions } from "./container"
import {
  readPaymentTruth,
  type PaymentTruth,
  type PaymentTruthPayment,
} from "../payments/read-payment-truth"

/**
 * Shared payment-truth reconciliation (§8.7.3 H2-H8, §9.6).
 *
 * Everything in this file re-derives its verdict from Medusa's own
 * Payment/Capture/Refund state through `readPaymentTruth` and the
 * Charge↔Payment Collection Module Link — never from a Stripe event payload
 * and never from a browser redirect. `record-payment-captured`,
 * `reconcile-commission-payment` and `resolve-charge-mismatch` are the three
 * workflows built on it; the subscriber and the 60-second job will both call
 * the same reconcile workflow, so a missing event can never strand a captured
 * payment and an overlapping tick can never double-apply one.
 */

/**
 * §9.6 reconciler threshold: an authorization that has sat uncaptured for this
 * long is reported with the `COMMISSION_PAYMENT_AUTHORIZATION_STALE` warn
 * code. Default 24 hours; record any change here in §11.
 */
export const AUTHORIZATION_AGE_ALERT_MS = 24 * 60 * 60 * 1000

/** Stable warn codes the reconciler emits (asserted by the probe). */
export const PAYMENT_RECONCILIATION_WARN_CODES = {
  AUTHORIZATION_STALE: "COMMISSION_PAYMENT_AUTHORIZATION_STALE",
  /**
   * The authorization age could not be read at all. Unknown is reported so an
   * operator sees it; it is never treated as fresh or as stale, and it never
   * authorizes a production advance.
   */
  AUTHORIZATION_UNKNOWN: "COMMISSION_PAYMENT_AUTHORIZATION_UNKNOWN",
  BALANCE_AWAITING_STAFF: "COMMISSION_BALANCE_CAPTURED_AWAITING_STAFF",
  UNMAPPED_COLLECTION: "COMMISSION_PAYMENT_UNMAPPED_COLLECTION",
} as const

/**
 * The actor the payment-truth path acts as: a system actor carrying the
 * finance role, which is what the `deposit_pending>sculpting` guard requires
 * (D4 — the guard table is not loosened for this path).
 */
export const PAYMENT_TRUTH_SYSTEM_ACTOR: CommissionActor = {
  kind: "system",
  id: null,
  roles: ["finance"],
}

/** Same actor policy the system-path service helpers enforce. */
export function assertPaymentTruthActor(actor: CommissionActor): void {
  if (actor.kind === "customer") {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ACTOR")
  }
  if (
    (actor.kind === "user" || actor.kind === "system") &&
    !actor.roles.includes("finance") &&
    !actor.roles.includes("admin")
  ) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "FORBIDDEN_ROLE")
  }
}

/* ------------------------------------------------------------------------- *
 * Charge ↔ Payment Collection resolution (§8.7.3 H3)
 * ------------------------------------------------------------------------- */

export type ChargeLinkResolution =
  | { ok: true; charge: CommissionChargeRow }
  | {
      ok: false
      code: "LINK_MISSING" | "LINK_AMBIGUOUS" | "LINK_INCONSISTENT"
      charges: CommissionChargeRow[]
    }

type LinkRow = {
  commission_charge_id: string | null
  payment_collection_id: string | null
}

/** The Module Link's own rows — the only payment-side anchor (H3, H6). */
async function listChargeCollectionLinkRows(
  container: MedusaContainer,
  filters: { commission_charge_id?: string; payment_collection_id?: string }
): Promise<LinkRow[]> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const { data } = await query.graph({
    entity: "commission_charge_payment_collection",
    fields: ["commission_charge_id", "payment_collection_id"],
    filters,
  })

  return (data ?? []) as LinkRow[]
}

/**
 * Resolve a Payment Collection to exactly one CommissionCharge through the
 * Module Link. Missing, duplicated or inconsistent links fail closed — a
 * table scan heuristic is never the fallback (H3).
 */
export async function resolveChargeByCollection(
  container: MedusaContainer,
  paymentCollectionId: string
): Promise<ChargeLinkResolution> {
  const service = resolveCommissions(container)
  const rows = await listChargeCollectionLinkRows(container, {
    payment_collection_id: paymentCollectionId,
  })

  const chargeIds = [
    ...new Set(
      rows
        .map((row) => row.commission_charge_id)
        .filter((id): id is string => typeof id === "string")
    ),
  ]

  if (chargeIds.length === 0) {
    return { ok: false, code: "LINK_MISSING", charges: [] }
  }

  const charges: CommissionChargeRow[] = []
  for (const id of chargeIds) {
    charges.push(await service.retrieveChargeOrThrow(id))
  }

  if (chargeIds.length > 1) {
    return { ok: false, code: "LINK_AMBIGUOUS", charges }
  }

  const charge = charges[0]
  if (charge.payment_collection_id !== paymentCollectionId) {
    // The link and the charge's own mapping column disagree: inconsistent.
    return { ok: false, code: "LINK_INCONSISTENT", charges: [charge] }
  }

  return { ok: true, charge }
}

/**
 * Resolve the one Payment Collection a charge is anchored to. The charge's
 * own `payment_collection_id` column is a consistency copy; the Module Link is
 * the authority, so both must exist and agree (H3).
 */
export async function resolveCollectionByCharge(
  container: MedusaContainer,
  charge: CommissionChargeRow
): Promise<
  | { ok: true; payment_collection_id: string }
  | { ok: false; code: "LINK_MISSING" | "LINK_AMBIGUOUS" | "LINK_INCONSISTENT" }
> {
  if (!charge.payment_collection_id) {
    return { ok: false, code: "LINK_MISSING" }
  }

  const rows = await listChargeCollectionLinkRows(container, {
    commission_charge_id: charge.id,
  })

  if (rows.length === 0) return { ok: false, code: "LINK_MISSING" }
  if (rows.length > 1) return { ok: false, code: "LINK_AMBIGUOUS" }

  const linkedCollectionId = rows[0].payment_collection_id
  if (
    typeof linkedCollectionId !== "string" ||
    linkedCollectionId !== charge.payment_collection_id
  ) {
    return { ok: false, code: "LINK_INCONSISTENT" }
  }

  return { ok: true, payment_collection_id: charge.payment_collection_id }
}

/* ------------------------------------------------------------------------- *
 * The capture guard (§8.7.3 H4)
 * ------------------------------------------------------------------------- */

/**
 * A Medusa amount is a major-unit decimal, and every FORMA row it is compared
 * to (`charge.amount_minor`, a snapshot's `total_minor`) is bani. This was
 * written the other way round — "Medusa stores every amount in the currency's
 * minor units" — which was true only while the writes were also wrong, so the
 * capture guard agreed with a 100× charge. One direction, always.
 */
export function normalizeMinorUnits(
  value: number | string,
  field: string
): number {
  try {
    return fromMedusaAmount(value)
  } catch {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `Payment truth: ${field} is not a finite amount.`
    )
  }
}

export type CaptureGuardCode =
  | "PAYMENT_NOT_CAPTURED"
  | "AWAITING_CAPTURE"
  | "AMBIGUOUS_PAYMENT"
  | "CURRENCY_MISMATCH"
  | "AMOUNT_MISMATCH"
  | "PAYMENT_REFUNDED"
  | "PAYMENT_HOLD"
  | "CHARGE_COLLECTION_MISMATCH"

export type CaptureVerdict =
  | {
      ok: true
      payment: PaymentTruthPayment
      /** The Medusa capture identity the D6 event key is derived from. */
      capture_id: string
      captured_minor: number
    }
  | { ok: false; code: CaptureGuardCode }

/**
 * H4 in one place: a charge may only be claimed captured when the Payment
 * row is fully captured for the exact charge amount and currency, nothing is
 * refunded, no hold or dispute is open, and the link is the one true anchor.
 */
export function evaluateCaptureTruth(input: {
  truth: PaymentTruth
  charge: CommissionChargeRow
  commission: CommissionRow
}): CaptureVerdict {
  const { truth, charge, commission } = input

  if (truth.payment_collection_id !== charge.payment_collection_id) {
    return { ok: false, code: "CHARGE_COLLECTION_MISMATCH" }
  }

  // Currency first: amounts are never compared across currencies.
  const normalize = (code: string | null): string => (code ?? "").toLowerCase()
  if (
    normalize(truth.currency_code) !== normalize(charge.currency_code) ||
    truth.payments.some(
      (payment) =>
        normalize(payment.currency_code) !== normalize(charge.currency_code)
    )
  ) {
    return { ok: false, code: "CURRENCY_MISMATCH" }
  }
  if (
    commission.currency_code &&
    normalize(charge.currency_code) !== normalize(commission.currency_code)
  ) {
    return { ok: false, code: "CURRENCY_MISMATCH" }
  }

  const livePayments = truth.payments.filter(
    (payment) => payment.canceled_at === null
  )
  if (livePayments.length === 0) return { ok: false, code: "PAYMENT_NOT_CAPTURED" }
  if (livePayments.length > 1) return { ok: false, code: "AMBIGUOUS_PAYMENT" }

  const payment = livePayments[0]
  if (payment.captured_at === null) {
    // Authorized but never captured: stays unpaid (H4).
    return { ok: false, code: "AWAITING_CAPTURE" }
  }
  if (payment.captures.length === 0) {
    // `captured_at` without a capture identity cannot claim per D6.
    return { ok: false, code: "PAYMENT_NOT_CAPTURED" }
  }

  const capturedMinor = payment.captures.reduce(
    (total, capture) =>
      total + normalizeMinorUnits(capture.amount, `capture ${capture.id}.amount`),
    0
  )
  if (!Number.isInteger(capturedMinor) || capturedMinor !== charge.amount_minor) {
    return { ok: false, code: "AMOUNT_MISMATCH" }
  }

  const refundedMinor = refundedExposureMinor(truth)
  if (refundedMinor !== 0) return { ok: false, code: "PAYMENT_REFUNDED" }

  if (charge.payment_hold || charge.disputed_at) {
    return { ok: false, code: "PAYMENT_HOLD" }
  }

  const lastCapture = [...payment.captures].sort(
    (left, right) => left.created_at.localeCompare(right.created_at)
  )[payment.captures.length - 1]

  return {
    ok: true,
    payment,
    capture_id: lastCapture.id,
    captured_minor: capturedMinor,
  }
}

/**
 * Net captured funds (H7): gross captures minus the refunds that moved (or
 * are moving) money back. Pending refunds are counted — a refund in flight is
 * exposure, not a pass.
 */
export function netCapturedMinor(truth: PaymentTruth): number {
  const captured = truth.payments.reduce(
    (total, payment) =>
      total +
      payment.captures.reduce(
        (sum, capture) =>
          sum + normalizeMinorUnits(capture.amount, `capture ${capture.id}.amount`),
        0
      ),
    0
  )
  return captured - refundedExposureMinor(truth)
}

/**
 * Refunds that count as exposure: confirmed by the provider, or still in
 * flight. Failed refunds are soft-deleted by Medusa and never counted.
 */
export function refundedExposureMinor(truth: PaymentTruth): number {
  return truth.payments.reduce(
    (total, payment) =>
      total +
      payment.refunds
        .filter((refund) =>
          ["succeeded", "pending"].includes(refund.status.toLowerCase())
        )
        .reduce(
          (sum, refund) =>
            sum + normalizeMinorUnits(refund.amount, `refund ${refund.id}.amount`),
          0
        ),
    0
  )
}

/**
 * D6 refund identity for a collection: the most recent refund that moved (or
 * is moving) money back. Refund bookkeeping is keyed by it, so an overlapping
 * subscriber and job tick can never write the audit event twice.
 */
export function latestRefundEventKey(truth: PaymentTruth): string {
  const refunds = truth.payments
    .flatMap((payment) => payment.refunds)
    .filter((refund) =>
      ["succeeded", "pending"].includes(refund.status.toLowerCase())
    )
    .sort((left, right) => left.created_at.localeCompare(right.created_at))
  const latest = refunds[refunds.length - 1]
  if (!latest) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "REFUND_IDENTITY_MISSING"
    )
  }
  return `refund:${latest.id}`
}

/**
 * D5 mismatch resolution exposure rule: a mismatch may only be resolved when
 * the provider-backed Medusa state for the charge's collection holds no net
 * captured funds and no live authorization — never captured, fully refunded
 * (a completed refund) or voided/canceled. Anything else answers
 * `EXPOSURE_REMAINS`.
 */
export function evaluateMismatchExposure(
  truth: PaymentTruth | null
): { exposure_free: boolean; net_captured_minor: number; live_authorization: boolean } {
  if (!truth) {
    return { exposure_free: false, net_captured_minor: 0, live_authorization: false }
  }

  const netCaptured = netCapturedMinor(truth)
  const liveAuthorization = truth.payments.some(
    (payment) => payment.captured_at === null && payment.canceled_at === null
  )

  return {
    exposure_free: netCaptured <= 0 && !liveAuthorization,
    net_captured_minor: netCaptured,
    live_authorization: liveAuthorization,
  }
}

/* ------------------------------------------------------------------------- *
 * Authorization age (§9.6 reconciler alert)
 * ------------------------------------------------------------------------- */

/**
 * The earliest timestamp at which the collection's money was authorized —
 * the payment row's creation, or the session's authorization when it is
 * older. Read through Medusa Query, like every other payment fact here.
 *
 * Field type: Postgres hands `timestamptz` back as a `Date` instance while the
 * query layer may serialize it as an ISO string; both are the same fact and
 * both are accepted (`toAuthorizationTime`). Relying on `typeof === "string"`
 * silently discarded every `Date` and made a live authorization look unreadable.
 *
 * Unreadable is a deliberate third state, not `null` standing in for "fresh":
 * when the collection exists but no payment/session yields a parsable
 * timestamp, the age is UNKNOWN. The caller logs
 * `COMMISSION_PAYMENT_AUTHORIZATION_UNKNOWN` once per collection and treats the
 * value as "no age evidence" — it is never stale-alerted on a guess and it
 * never advances production (the awaiting-capture path cannot advance at all).
 */
export async function readAuthorizationTimestamp(
  container: MedusaContainer,
  paymentCollectionId: string
): Promise<Date | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const { data } = await query.graph({
    entity: "payment_collection",
    fields: [
      "payments.created_at",
      "payment_sessions.authorized_at",
    ],
    filters: { id: paymentCollectionId },
  })

  const collection = data[0] as
    | {
        payments?: { created_at: AuthorizationStamp }[] | null
        payment_sessions?: { authorized_at: AuthorizationStamp }[] | null
      }
    | undefined
  if (!collection) return null

  const times = [
    ...(collection.payments ?? []).map((payment) => payment.created_at),
    ...(collection.payment_sessions ?? []).map((session) => session.authorized_at),
  ]
    .map(toAuthorizationTime)
    .filter((time): time is number => time !== null)

  if (times.length === 0) {
    // Conservative fallback: unknown age. Log it exactly once per collection
    // so a 60-second reconciler tick cannot flood the log with the same line.
    if (!unknownAuthorizationWarned.has(paymentCollectionId)) {
      unknownAuthorizationWarned.add(paymentCollectionId)
      logWarn(
        container,
        PAYMENT_RECONCILIATION_WARN_CODES.AUTHORIZATION_UNKNOWN,
        { payment_collection_id: paymentCollectionId }
      )
    }
    return null
  }
  return new Date(Math.min(...times))
}

type AuthorizationStamp = string | Date | number | null | undefined

/** Collections whose authorization age was unreadable and already logged. */
const unknownAuthorizationWarned = new Set<string>()

/** `Date`, ISO string or epoch millis → millis; anything unparsable → null. */
function toAuthorizationTime(value: AuthorizationStamp): number | null {
  if (value === null || value === undefined) return null
  const time =
    value instanceof Date
      ? value.getTime()
      : typeof value === "number"
        ? value
        : new Date(value).getTime()
  return Number.isFinite(time) ? time : null
}

/** True when an uncaptured authorization is older than the alert threshold. */
export function authorizationIsStale(
  authorizedAt: Date | null,
  now: Date = new Date()
): boolean {
  if (!authorizedAt) return false
  return now.getTime() - authorizedAt.getTime() > AUTHORIZATION_AGE_ALERT_MS
}

/* ------------------------------------------------------------------------- *
 * The guarded production advance (§8.7.3 H5, D4)
 * ------------------------------------------------------------------------- */

export type ProductionAdvanceResult = {
  advanced: boolean
  commission_status: CommissionRow["status"]
  warn_code: string | null
}

/**
 * The only production edge the payment-truth path may run is
 * `deposit_pending → sculpting` (D4). A captured balance charge is marked
 * captured by the claim and reported with
 * `COMMISSION_BALANCE_CAPTURED_AWAITING_STAFF` — shipping is a staff action.
 *
 * The transition runs with the freshly re-read expected status and aggregate
 * version, as the system actor carrying the finance role. A stale CAS is
 * retried exactly once with a re-read version; if it is stale again the
 * verified payment truth stays recorded and the next reconciler tick retries
 * — the claim is never re-run and no state regresses.
 */
export async function advanceCommissionAfterCapture(
  container: MedusaContainer,
  charge: CommissionChargeRow
): Promise<ProductionAdvanceResult> {
  const service = resolveCommissions(container)
  const commission = await service.retrieveCommissionOrThrow(
    charge.commission_id
  )

  if (charge.purpose === "balance") {
    if (commission.status === "balance_pending") {
      logWarn(container, PAYMENT_RECONCILIATION_WARN_CODES.BALANCE_AWAITING_STAFF, {
        charge_id: charge.id,
        commission_id: commission.id,
      })
      return {
        advanced: false,
        commission_status: commission.status,
        warn_code: PAYMENT_RECONCILIATION_WARN_CODES.BALANCE_AWAITING_STAFF,
      }
    }
    return { advanced: false, commission_status: commission.status, warn_code: null }
  }

  if (commission.status !== "deposit_pending") {
    // Production already moved past the deposit edge — nothing pending.
    return { advanced: false, commission_status: commission.status, warn_code: null }
  }

  const transition = async (expectedVersion: number) =>
    service.transitionCommission({
      id: commission.id,
      expected_status: "deposit_pending",
      expected_aggregate_version: expectedVersion,
      to_status: "sculpting",
      actor: PAYMENT_TRUTH_SYSTEM_ACTOR,
      reason: `payment:captured:${charge.purpose}`,
    })

  try {
    const result = await transition(commission.aggregate_version)
    return {
      advanced: true,
      commission_status: result.commission.status,
      warn_code: null,
    }
  } catch (error) {
    if (!isStaleConflict(error)) throw error
  }

  // Stale exactly once: re-read, and only retry while the edge is still the
  // pending deposit edge. Anything else waits for the next tick.
  const reread = await service.retrieveCommissionOrThrow(commission.id)
  if (reread.status !== "deposit_pending") {
    return { advanced: false, commission_status: reread.status, warn_code: null }
  }
  try {
    const result = await transition(reread.aggregate_version)
    return {
      advanced: true,
      commission_status: result.commission.status,
      warn_code: null,
    }
  } catch (error) {
    if (!isStaleConflict(error)) throw error
    logWarn(container, "COMMISSION_TRANSITION_STALE", {
      charge_id: charge.id,
      commission_id: reread.id,
    })
    return {
      advanced: false,
      commission_status: reread.status,
      warn_code: "COMMISSION_TRANSITION_STALE",
    }
  }
}

function isStaleConflict(error: unknown): boolean {
  return (
    error instanceof MedusaError &&
    error.type === MedusaError.Types.CONFLICT &&
    /STALE/.test(error.message)
  )
}

/** One stable warn line: ids only, never a payload or secret (§8.7.3 J). */
export function logWarn(
  container: MedusaContainer,
  code: string,
  fields: Record<string, string | null | undefined>
): void {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const detail = Object.entries(fields)
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([key, value]) => `${key}=${value}`)
    .join(" ")
  logger.warn(`${code}${detail ? ` ${detail}` : ""}`)
}

export { readPaymentTruth }
