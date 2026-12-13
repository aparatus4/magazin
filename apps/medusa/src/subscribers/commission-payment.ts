import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import {
  logWarn,
  PAYMENT_RECONCILIATION_WARN_CODES,
  PAYMENT_TRUTH_SYSTEM_ACTOR,
  resolveChargeByCollection,
} from "../lib/commissions/payment-reconciliation"
import { reconcileCommissionPaymentWorkflow } from "../workflows/commissions/reconcile-commission-payment"

/**
 * Wake-up only (§8.7.3 H2, §9.6).
 *
 * The scheduled reconciler is the safety net; this subscriber just makes the
 * common case immediate. It treats the event payload as nothing more than an
 * identifier, re-reads Medusa's own Payment through the Query API, resolves the
 * Payment Collection to exactly one CommissionCharge through the Module Link,
 * and runs the same idempotent reconcile workflow the job runs.
 *
 * A subscriber that throws fails delivery, so every missing/ambiguous link and
 * every foreign collection is logged (ids + code only) and swallowed. The
 * 60-second job will retry whatever this path cannot map.
 *
 * Event names are Medusa's real payment events, confirmed in
 * `@medusajs/utils` `PaymentEvents` (`payment.captured`, `payment.refunded`)
 * and their emitters in `@medusajs/core-flows`
 * (`payment/workflows/capture-payment.js`,
 * `payment/workflows/refund-payment.js`). Both payloads are `{ id }`, the
 * Medusa Payment id. No dispute/authorization event exists in 2.23.1; the only
 * other payment-namespace event is `payment.webhook_received`, which carries a
 * provider payload and no payment identifier, so it is not subscribed here.
 */
export const config: SubscriberConfig = {
  event: ["payment.captured", "payment.refunded"],
}

const MISSING_ID = "COMMISSION_PAYMENT_EVENT_WITHOUT_ID"
const UNRESOLVED_PAYMENT = "COMMISSION_PAYMENT_EVENT_UNRESOLVED"

function errorCodeOf(error: unknown): string {
  const candidate =
    error && typeof error === "object" && "message" in error
      ? (error as { message?: unknown }).message
      : error
  const message = typeof candidate === "string" ? candidate : ""
  const match = /^[A-Z][A-Z0-9_]{2,}/.exec(message.trim())
  return match ? match[0] : "WORKFLOW_ERROR"
}

function readPaymentId(data: unknown): string | null {
  if (!data || typeof data !== "object") return null
  const id = (data as { id?: unknown }).id
  return typeof id === "string" && id.length > 0 ? id : null
}

export default async function commissionPaymentSubscriber({
  event,
  container,
}: SubscriberArgs<{ id?: string }>): Promise<void> {
  try {
    const paymentId = readPaymentId(event?.data)
    if (!paymentId) {
      logWarn(container, MISSING_ID, {})
      return
    }

    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const { data } = await query.graph({
      entity: "payment",
      fields: ["id", "payment_collection_id"],
      filters: { id: paymentId },
    })

    const payment = data?.[0] as
      | { id?: string; payment_collection_id?: string | null }
      | undefined
    const paymentCollectionId = payment?.payment_collection_id ?? null
    if (!paymentCollectionId) {
      logWarn(container, UNRESOLVED_PAYMENT, { payment_id: paymentId })
      return
    }

    const link = await resolveChargeByCollection(container, paymentCollectionId)
    if (!link.ok) {
      logWarn(container, PAYMENT_RECONCILIATION_WARN_CODES.UNMAPPED_COLLECTION, {
        payment_collection_id: paymentCollectionId,
        reason: link.code,
      })
      return
    }

    const { errors } = await reconcileCommissionPaymentWorkflow(container).run({
      input: { charge_id: link.charge.id, actor: PAYMENT_TRUTH_SYSTEM_ACTOR },
      throwOnError: false,
    })

    if (Array.isArray(errors) && errors.length > 0) {
      const first = errors[0] as { error?: unknown }
      logWarn(container, "COMMISSION_PAYMENT_RECONCILE_FAILED", {
        charge_id: link.charge.id,
        reason: errorCodeOf(first?.error ?? first),
      })
    }
  } catch (error) {
    // Never throw: a failed delivery would also drop the retry.
    logWarn(container, "COMMISSION_PAYMENT_SUBSCRIBER_ERROR", {
      reason: errorCodeOf(error),
    })
  }
}
