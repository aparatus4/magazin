import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import { resolveCommissions } from "../lib/commissions/container"
import { PAYMENT_TRUTH_SYSTEM_ACTOR } from "../lib/commissions/payment-reconciliation"
import type { CommissionChargeRow } from "../modules/commissions/service"
import {
  reconcileCommissionPaymentWorkflow,
  type ReconcileAction,
  type ReconcileCommissionPaymentWorkflowOutput,
} from "../workflows/commissions/reconcile-commission-payment"

/**
 * The 60-second commission payment reconciler (§9.6, §8.7.3 H4/H7).
 *
 * Two sources, one idempotent workflow:
 *
 * - **charges Medusa may still claim** — every `requires_payment`,
 *   `processing` or `authorized` charge, read by state;
 * - **charges whose net captured amount can still change on a live
 *   commission** — every charge in `requires_payment`, `processing`,
 *   `authorized`, `captured`, `partially_refunded` or `refunded` that belongs
 *   to a commission that has not reached a terminal state (`shipped`,
 *   `cancelled`). This is what closes the refund blind spot: the Payment
 *   module's `refundPayment` emits no `payment.refunded`, and a refund on a
 *   balance charge — or on a deposit whose commission has moved on — must
 *   still become a hold before any shipment guard can pass.
 *
 * The second source pages live commissions (`LIVE_COMMISSION_PAGE_SIZE` at a
 * time, ordered by id) and reads each commission's charges, so it stays
 * bounded by live work rather than growing with every captured charge ever
 * written. A charge seen by both sources is reconciled once per tick; the
 * workflow itself is the only idempotency layer, so this job keeps no
 * bookkeeping of its own and a repeated tick is safe by construction.
 *
 * A charge without a Payment Collection never reached checkout; there is
 * nothing to reconcile and it is skipped. One charge's failure is logged (id +
 * error code) and never aborts the tick.
 */

export const config = {
  name: "reconcile-commission-payments",
  schedule: "* * * * *",
}

type ActionCounts = {
  none: number
  captured: number
  awaiting_capture: number
  mismatch: number
  held: number
}

export type ReconcileTickChargeResult = {
  charge_id: string
  action: ReconcileAction | null
  error_code: string | null
}

export type ReconcileTickResult = {
  examined: number
  skipped: number
  errors: number
  actions: ActionCounts
  results: ReconcileTickChargeResult[]
}

/** Charges the reconciler may still be able to claim. */
const ACTIVE_CHARGE_STATES = [
  "requires_payment",
  "processing",
  "authorized",
] as const

/**
 * Charges whose net captured amount can still change while their commission is
 * live: everything an active-charge scan already sees, plus the captured and
 * refunded states. A refund through `paymentService.refundPayment` emits no
 * `payment.refunded`, so these are only ever noticed by this scan (H7).
 */
const RECONCILABLE_CHARGE_STATES = [
  "requires_payment",
  "processing",
  "authorized",
  "captured",
  "partially_refunded",
  "refunded",
] as const

/** A commission here can no longer ship or be edited: refunds are finance-side. */
const TERMINAL_COMMISSION_STATES = ["shipped", "cancelled"] as const

const LIVE_COMMISSION_PAGE_SIZE = 200

/**
 * Medusa serializes workflow errors into a plain object; only the stable code
 * at the start of the message is logged, never the payload or the ids inside
 * a provider message.
 */
function errorCodeOf(error: unknown): string {
  const candidate =
    error && typeof error === "object" && "message" in error
      ? (error as { message?: unknown }).message
      : error
  const message = typeof candidate === "string" ? candidate : ""
  const match = /^[A-Z][A-Z0-9_]{2,}/.exec(message.trim())
  return match ? match[0] : "WORKFLOW_ERROR"
}

function workflowErrorCode(errors: unknown): string {
  if (!Array.isArray(errors) || errors.length === 0) return "WORKFLOW_ERROR"
  const first = errors[0] as { error?: unknown }
  return errorCodeOf(first?.error ?? first)
}

/**
 * Charges whose net captured amount can still change on a commission that has
 * not reached a terminal state. Pages live commissions so the scan is bounded
 * by live work, never by the full history of captured charges.
 */
async function listChargesOnLiveCommissions(
  container: MedusaContainer
): Promise<CommissionChargeRow[]> {
  const service = resolveCommissions(container)
  const out: CommissionChargeRow[] = []

  let skip = 0
  for (;;) {
    const commissions = await service.listCommissions(
      { status: { $nin: [...TERMINAL_COMMISSION_STATES] } },
      { take: LIVE_COMMISSION_PAGE_SIZE, skip, order: { id: "ASC" } }
    )
    if (commissions.length === 0) break

    for (const commission of commissions) {
      const charges = await service.listChargesFor(commission.id)
      for (const charge of charges) {
        if (
          charge.payment_collection_id &&
          (RECONCILABLE_CHARGE_STATES as readonly string[]).includes(charge.status)
        ) {
          out.push(charge)
        }
      }
    }

    if (commissions.length < LIVE_COMMISSION_PAGE_SIZE) break
    skip += LIVE_COMMISSION_PAGE_SIZE
  }

  return out
}

/** Deduplicate by charge id; a charge may appear in both scans on a race. */
async function collectCharges(container: MedusaContainer): Promise<{
  charges: CommissionChargeRow[]
  skipped: number
}> {
  const service = resolveCommissions(container)
  const active = await service.listActiveChargesByState([...ACTIVE_CHARGE_STATES])
  const live = await listChargesOnLiveCommissions(container)

  const byId = new Map<string, CommissionChargeRow>()
  for (const charge of [...active, ...live]) {
    if (!byId.has(charge.id)) byId.set(charge.id, charge)
  }

  let skipped = 0
  const charges: CommissionChargeRow[] = []
  for (const charge of byId.values()) {
    if (!charge.payment_collection_id) {
      skipped += 1
      continue
    }
    charges.push(charge)
  }
  return { charges, skipped }
}

function countAction(counts: ActionCounts, action: ReconcileAction): void {
  switch (action) {
    case "captured":
      counts.captured += 1
      break
    case "awaiting_capture":
      counts.awaiting_capture += 1
      break
    case "mismatch":
      counts.mismatch += 1
      break
    case "hold":
      counts.held += 1
      break
    default:
      // `none`, and the unreachable `unmapped` for a charge-anchored input.
      counts.none += 1
  }
}

export default async function reconcileCommissionPayments(
  container: MedusaContainer
): Promise<ReconcileTickResult> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const actions: ActionCounts = {
    none: 0,
    captured: 0,
    awaiting_capture: 0,
    mismatch: 0,
    held: 0,
  }
  const results: ReconcileTickChargeResult[] = []

  let charges: CommissionChargeRow[] = []
  let skipped = 0
  try {
    const collected = await collectCharges(container)
    charges = collected.charges
    skipped = collected.skipped
  } catch (error) {
    logger.error(
      `commission payment reconciler: enumeration failed code=${errorCodeOf(error)}`
    )
    return {
      examined: 0,
      skipped: 0,
      errors: 1,
      actions,
      results,
    }
  }

  let errors = 0
  for (const charge of charges) {
    try {
      const { result, errors: workflowErrors } =
        await reconcileCommissionPaymentWorkflow(container).run({
          input: { charge_id: charge.id, actor: PAYMENT_TRUTH_SYSTEM_ACTOR },
          throwOnError: false,
        })

      if (Array.isArray(workflowErrors) && workflowErrors.length > 0) {
        errors += 1
        const code = workflowErrorCode(workflowErrors)
        logger.warn(
          `commission payment reconciler: charge=${charge.id} code=${code}`
        )
        results.push({ charge_id: charge.id, action: null, error_code: code })
        continue
      }

      const output = result as ReconcileCommissionPaymentWorkflowOutput
      countAction(actions, output.action)
      results.push({
        charge_id: charge.id,
        action: output.action,
        error_code: null,
      })
    } catch (error) {
      errors += 1
      const code = errorCodeOf(error)
      logger.warn(
        `commission payment reconciler: charge=${charge.id} code=${code}`
      )
      results.push({ charge_id: charge.id, action: null, error_code: code })
    }
  }

  // One line per tick: counts only. Charge/commission ids never appear here.
  logger.info(
    "commission payment reconciler: " +
      `examined=${charges.length} skipped=${skipped} errors=${errors} ` +
      `none=${actions.none} captured=${actions.captured} ` +
      `awaiting_capture=${actions.awaiting_capture} ` +
      `mismatch=${actions.mismatch} held=${actions.held}`
  )

  return { examined: charges.length, skipped, errors, actions, results }
}
