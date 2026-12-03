import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import type { CommissionChargePurpose, CommissionStatus } from "@forma/contracts/commission"

import {
  COMMISSION_PAYMENT_CAPTURED_EVENT,
  funnelEventForCapture,
  funnelEventForStatusChange,
  type FunnelEvent,
} from "../lib/analytics/policy"
import { sendFunnelEvent } from "../lib/analytics/umami"
import { resolveCommissions } from "../lib/commissions/container"
import { COMMISSION_STATUS_CHANGED_EVENT } from "../lib/commissions/notifications/policy"

/**
 * The server half of the portrait funnel (§9.6 item 2341, D-42).
 *
 * Two events feed it, both released only after their workflow committed:
 * `commission.payment_captured` (the deposit and the balance) and
 * `commission.status_changed` (the proof approval). The commission carries the
 * anonymous id the consenting browser sent with the brief; without one — the
 * common case, since analytics is opt-in — nothing is sent.
 *
 * Everything here is best effort. A missing row, a degraded collector, an absent
 * configuration or a payload that does not parse is a logged code and a return:
 * a subscriber that throws fails delivery, and the retry would re-announce a
 * payment that already happened.
 */
export const config: SubscriberConfig = {
  event: [COMMISSION_PAYMENT_CAPTURED_EVENT, COMMISSION_STATUS_CHANGED_EVENT],
}

const COMMISSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

function logCode(
  container: SubscriberArgs["container"],
  level: "info" | "warn",
  code: string,
  fields: Record<string, string | number | boolean | null | undefined> = {},
): void {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const detail = Object.entries(fields)
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([key, value]) => `${key}=${value}`)
    .join(" ")
  logger[level](`${code}${detail ? ` ${detail}` : ""}`)
}

const asRecord = (data: unknown): Record<string, unknown> | null =>
  typeof data === "object" && data !== null && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : null

const readCommissionId = (record: Record<string, unknown>): string | null => {
  const id = record.commission_id
  return typeof id === "string" && COMMISSION_ID_PATTERN.test(id) ? id : null
}

export default async function commissionAnalyticsSubscriber({
  event,
  container,
}: SubscriberArgs<unknown>): Promise<void> {
  try {
    const record = asRecord(event?.data)
    const commissionId = record ? readCommissionId(record) : null
    if (!record || !commissionId) {
      logCode(container, "warn", "COMMISSION_ANALYTICS_EVENT_UNPARSED")
      return
    }

    const service = resolveCommissions(container)

    let analyticsId: string | null = null
    let proofRevision = 0
    try {
      const commission = await service.retrieveCommissionOrThrow(commissionId)
      analyticsId = commission.analytics_id ?? null
      proofRevision = commission.proof_revision ?? 0
    } catch {
      // A missing row is not this subscriber's problem: the email subscriber and
      // the reconciler own that diagnosis.
      logCode(container, "warn", "COMMISSION_ANALYTICS_COMMISSION_UNREADABLE")
      return
    }

    // Consent is the gate: no id means the visitor never turned analytics on.
    if (!analyticsId) return

    let funnel: FunnelEvent | null = null
    if (event.name === COMMISSION_PAYMENT_CAPTURED_EVENT) {
      const purpose = record.purpose
      const chargeId = record.charge_id
      if (
        (purpose === "deposit" || purpose === "balance") &&
        typeof chargeId === "string" &&
        chargeId.length > 0
      ) {
        funnel = funnelEventForCapture({
          purpose: purpose as CommissionChargePurpose,
          charge_id: chargeId,
          first_claim: record.first_claim === true,
        })
      }
    } else if (event.name === COMMISSION_STATUS_CHANGED_EVENT) {
      const fromStatus = typeof record.from_status === "string" ? record.from_status : null
      const toStatus = typeof record.to_status === "string" ? record.to_status : null
      if (toStatus) {
        funnel = funnelEventForStatusChange({
          from_status: fromStatus as CommissionStatus | null,
          to_status: toStatus as CommissionStatus,
          proof_revision: proofRevision,
        })
      }
    }

    if (!funnel) return

    const result = await sendFunnelEvent({ id: analyticsId, funnel })
    if (result === "failed" || result === "refused") {
      logCode(container, "warn", "COMMISSION_ANALYTICS_NOT_SENT", {
        event: funnel.event,
        reason: result,
      })
    }
  } catch (error) {
    // Never throw: the funnel is not worth a redelivery loop.
    logCode(container, "warn", "COMMISSION_ANALYTICS_SUBSCRIBER_ERROR", {
      reason: error instanceof Error ? error.name : "unknown",
    })
  }
}
