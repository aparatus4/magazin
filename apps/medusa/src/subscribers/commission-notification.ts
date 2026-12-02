import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import type { CommissionStatus } from "@forma/contracts/commission"

import { isEmailTransportConfigured } from "../lib/env"
import { resolveCommissions } from "../lib/commissions/container"
import { sendCommissionNotification } from "../lib/commissions/notifications/dispatch"
import {
  COMMISSION_ID_PATTERN,
  COMMISSION_STATUS_CHANGED_EVENT,
  buildCommissionAccountUrl,
  readStorefrontOrigin,
  resolveCommissionEmailMoment,
} from "../lib/commissions/notifications/policy"

/**
 * The transaction email half of §9.6.
 *
 * `create-commission` and `transition-commission` emit
 * `commission.status_changed` through `emitEventStep`, which releases the event
 * only after the workflow has committed — so this subscriber is strictly
 * downstream of a successful state change and never of a rolled-back one.
 *
 * Everything here is best-effort by design: an inbox is not a production
 * dependency. A missing recipient, an unknown commission, an unparseable
 * payload or an absent transport is logged by code and swallowed, because a
 * subscriber that throws fails delivery and the retry would re-announce a state
 * change that already happened. The one thing that must not be swallowed is the
 * deduplication key: it lives on the notification row, so a redelivery is
 * cheap and a failed send is retried by the notification module itself.
 */
export const config: SubscriberConfig = {
  event: [COMMISSION_STATUS_CHANGED_EVENT],
}

type NotificationPayload = {
  commission_id: string
  from_status: CommissionStatus | null
  to_status: CommissionStatus
  revision: number
}

function logCode(
  container: SubscriberArgs["container"],
  level: "info" | "warn",
  code: string,
  fields: Record<string, string | number | null | undefined> = {},
): void {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const detail = Object.entries(fields)
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([key, value]) => `${key}=${value}`)
    .join(" ")

  logger[level](`${code}${detail ? ` ${detail}` : ""}`)
}

/**
 * Strict, hand-written parse: the payload crossing the event bus is
 * attacker-influenced only in the sense that a bug can put anything there, and
 * a `from_status` that is not a real status would silently change which email
 * a customer gets.
 */
function readPayload(data: unknown): NotificationPayload | null {
  if (!data || typeof data !== "object") return null
  const record = data as Record<string, unknown>

  const commissionId = record.commission_id
  const toStatus = record.to_status
  const fromStatus = record.from_status ?? null
  const revision = record.revision

  if (typeof commissionId !== "string" || !COMMISSION_ID_PATTERN.test(commissionId)) {
    return null
  }
  if (typeof toStatus !== "string" || toStatus.length === 0 || toStatus.length > 40) {
    return null
  }
  if (fromStatus !== null && (typeof fromStatus !== "string" || fromStatus.length > 40)) {
    return null
  }
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1) {
    return null
  }

  return {
    commission_id: commissionId,
    from_status: fromStatus as CommissionStatus | null,
    to_status: toStatus as CommissionStatus,
    revision,
  }
}

function errorCodeOf(error: unknown): string {
  const candidate =
    error && typeof error === "object" && "message" in error
      ? (error as { message?: unknown }).message
      : error
  const message = typeof candidate === "string" ? candidate : ""

  // The two failures this path actually hits before a sender exists: the
  // notification module has no provider registered for `email`, and a stale
  // provider answers with its own prose. Name them instead of logging
  // WORKFLOW_ERROR for everything.
  if (/Could not find a notification provider/i.test(message)) {
    return "NO_NOTIFICATION_PROVIDER"
  }
  if (/notification provider .* is not enabled/i.test(message)) {
    return "NOTIFICATION_PROVIDER_DISABLED"
  }

  const match = /^[A-Z][A-Z0-9_]{2,}/.exec(message.trim())
  return match ? match[0] : "WORKFLOW_ERROR"
}

async function readCustomerEmail(
  container: SubscriberArgs["container"],
  customerId: string,
): Promise<string | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "customer",
    fields: ["id", "email"],
    filters: { id: customerId },
  })

  const customer = data?.[0] as { email?: string | null } | undefined
  const email = customer?.email?.trim() ?? ""
  // A transactional recipient has to look like an address; anything else is a
  // data problem, not a mailing list.
  return /^[^\s@]{1,254}@[^\s@]{1,253}$/.test(email) ? email : null
}

export default async function commissionNotificationSubscriber({
  event,
  container,
}: SubscriberArgs<Record<string, unknown>>): Promise<void> {
  try {
    const payload = readPayload(event?.data)
    if (!payload) {
      logCode(container, "warn", "COMMISSION_NOTIFICATION_EVENT_INVALID")
      return
    }

    const moment = resolveCommissionEmailMoment({
      from_status: payload.from_status,
      to_status: payload.to_status,
    })

    // Most transitions are deliberately silent (triage, finishing, rollbacks).
    if (!moment) return

    if (
      !isEmailTransportConfigured({
        RESEND_API_KEY: process.env.RESEND_API_KEY,
        RESEND_FROM: process.env.RESEND_FROM,
      })
    ) {
      // Expected in development: the Resend provider is not registered until a
      // real sender exists, so an `email` notification would fail rather than
      // send. Skipping writes no row and claims no key, so the same event
      // still sends once the transport is configured.
      logCode(container, "warn", "COMMISSION_NOTIFICATION_TRANSPORT_NOT_CONFIGURED", {
        commission_id: payload.commission_id,
        moment,
      })
      return
    }

    const service = resolveCommissions(container)

    let ownerCustomerId: string
    let commissionId: string
    try {
      const commission = await service.retrieveCommissionOrThrow(payload.commission_id)
      ownerCustomerId = commission.owner_customer_id
      commissionId = commission.id
    } catch (error) {
      logCode(container, "warn", "COMMISSION_NOTIFICATION_UNKNOWN_COMMISSION", {
        commission_id: payload.commission_id,
        reason: errorCodeOf(error),
      })
      return
    }

    const to = await readCustomerEmail(container, ownerCustomerId)
    if (!to) {
      logCode(container, "warn", "COMMISSION_NOTIFICATION_NO_RECIPIENT", {
        commission_id: commissionId,
      })
      return
    }

    const origin = readStorefrontOrigin(process.env.STORE_CORS)
    if (!origin) {
      // Fail closed: a relative or unparseable origin would ship a dead link.
      logCode(container, "warn", "COMMISSION_NOTIFICATION_NO_ACCOUNT_URL", {
        commission_id: commissionId,
      })
      return
    }

    const sent = await sendCommissionNotification(container, {
      to,
      moment,
      commission_id: commissionId,
      account_url: buildCommissionAccountUrl(origin, commissionId),
      revision: payload.revision,
      receiver_id: ownerCustomerId,
    })

    logCode(container, "info", "COMMISSION_NOTIFICATION_SENT", {
      commission_id: commissionId,
      moment,
      template: sent.template,
      revision: payload.revision,
      notification_id: sent.id,
      status: sent.status,
    })
  } catch (error) {
    // Never throw: a failed delivery would also drop the retry.
    logCode(container, "warn", "COMMISSION_NOTIFICATION_SUBSCRIBER_ERROR", {
      reason: errorCodeOf(error),
    })
  }
}
