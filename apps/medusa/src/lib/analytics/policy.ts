import type { AnalyticsEvent, AnalyticPropertyValue } from "@forma/contracts/analytics"

import type { CommissionChargePurpose, CommissionStatus } from "@forma/contracts/commission"

/**
 * Which funnel step a server-side fact is (§9.6 item 2341, D-42).
 *
 * Pure: the subscriber resolves the commission, this module decides whether the
 * fact is a funnel step at all, and the client in `./umami` does the one network
 * call. Keeping the decision here is what lets the mapping be tested without a
 * workflow, a database or a collector.
 *
 * Two rules shaped the mapping:
 *
 * 1. **Money is reported where money is recorded.** The deposit and balance
 *    events come from `commission.payment_captured`, not from the guarded status
 *    transition, because the capture is the claim that actually happened once
 *    (the CAS makes the replay answer `already_claimed`). The status change can
 *    be redelivered by the event bus; the payment claim cannot be won twice.
 * 2. **The browser reports what only the browser saw.** `portrait_start`,
 *    `portrait_photo_upload` and `portrait_proof_view` never appear here: the
 *    visitor's own page is present for those, and emitting them from Medusa would
 *    double-count every step.
 */

/** Emitted by `record-payment-captured` after the claim and the transition. */
export const COMMISSION_PAYMENT_CAPTURED_EVENT = "commission.payment_captured"

export type FunnelEvent = {
  event: AnalyticsEvent
  data?: Record<string, AnalyticPropertyValue>
}

/**
 * A captured charge. Only the balance is a funnel step: the deposit is the same
 * customer action as `portrait_start`'s session and is already reported from the
 * capture, so it is named here too rather than inferred from the status change.
 *
 * No property is attached: §9.5 forbids payment identifiers in analytics, and the
 * once-only guarantee comes from the claim (`first_claim`), not from a value in
 * the payload.
 */
export function funnelEventForCapture(input: {
  purpose: CommissionChargePurpose
  first_claim: boolean
}): FunnelEvent | null {
  // A replay of the claim is not a second payment.
  if (!input.first_claim) return null

  if (input.purpose === "deposit") return { event: "portrait_deposit" }
  if (input.purpose === "balance") return { event: "portrait_balance_paid" }
  return null
}

/**
 * A status change. Only approval is a funnel step: every other edge either has
 * a browser event of its own or is staff work the funnel does not measure.
 */
export function funnelEventForStatusChange(input: {
  from_status: CommissionStatus | null
  to_status: CommissionStatus
  proof_revision: number
}): FunnelEvent | null {
  if (input.from_status === "proof_sent" && input.to_status === "approved") {
    // The revision is the proof that was actually approved, and it doubles as
    // the dedupe subject: approving revision 2 is a different step from 1.
    return input.proof_revision > 0
      ? {
          event: "portrait_proof_approved",
          data: { proof_revision: input.proof_revision },
        }
      : { event: "portrait_proof_approved" }
  }

  return null
}
