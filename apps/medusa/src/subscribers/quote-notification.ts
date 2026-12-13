import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import { resolveQuotes } from "../lib/quotes/container"
import { isEmailTransportConfigured } from "../lib/env"
import { sendQuoteNotification } from "../lib/quotes/notifications/dispatch"
import {
  QUOTE_EMAIL_MOMENTS,
  QUOTE_ID_PATTERN,
  QUOTE_NOTIFICATION_EVENT,
  buildQuoteAccountUrl,
  readStorefrontOrigin,
  type QuoteEmailMoment,
} from "../lib/quotes/notifications/policy"

/**
 * The quote half of the transactional email set (§9.7 item 2578).
 *
 * The workflows emit `quote.notification` with the exact moment, through
 * `emitEventStep`, so this subscriber is strictly downstream of a committed
 * change. Everything is best-effort: an inbox is not a production dependency, so
 * a missing recipient, an unknown quote, an invalid payload or an absent
 * transport is logged by code and swallowed — a subscriber that throws would
 * force a redelivery that re-announces a change that already happened.
 *
 * The deduplication key lives on the notification row, so a redelivery is cheap
 * and a failed send is retried by the notification module.
 */
export const config: SubscriberConfig = {
  event: [QUOTE_NOTIFICATION_EVENT],
}

type NotificationPayload = {
  quote_id: string
  moment: QuoteEmailMoment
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

/** Strict parse: a moment outside the table would silently pick a template. */
function readPayload(data: unknown): NotificationPayload | null {
  if (!data || typeof data !== "object") return null
  const record = data as Record<string, unknown>

  const quoteId = record.quote_id
  const moment = record.moment
  const revision = record.revision

  if (typeof quoteId !== "string" || !QUOTE_ID_PATTERN.test(quoteId)) return null
  if (
    typeof moment !== "string" ||
    !(QUOTE_EMAIL_MOMENTS as readonly string[]).includes(moment)
  ) {
    return null
  }
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1) {
    return null
  }

  return {
    quote_id: quoteId,
    moment: moment as QuoteEmailMoment,
    revision,
  }
}

function errorCodeOf(error: unknown): string {
  const candidate =
    error && typeof error === "object" && "message" in error
      ? (error as { message?: unknown }).message
      : error
  const message = typeof candidate === "string" ? candidate : ""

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
  return /^[^\s@]{1,254}@[^\s@]{1,253}$/.test(email) ? email : null
}

export default async function quoteNotificationSubscriber({
  event,
  container,
}: SubscriberArgs<Record<string, unknown>>): Promise<void> {
  try {
    const payload = readPayload(event?.data)
    if (!payload) {
      logCode(container, "warn", "QUOTE_NOTIFICATION_EVENT_INVALID")
      return
    }

    if (
      !isEmailTransportConfigured({
        RESEND_API_KEY: process.env.RESEND_API_KEY,
        RESEND_FROM: process.env.RESEND_FROM,
      })
    ) {
      // Expected in development: no Resend provider is registered, so an
      // `email` notification would fail rather than send. Skipping writes no
      // row and claims no key, so the same event sends once a sender exists.
      logCode(container, "warn", "QUOTE_NOTIFICATION_TRANSPORT_NOT_CONFIGURED", {
        quote_id: payload.quote_id,
        moment: payload.moment,
        revision: payload.revision,
      })
      return
    }

    let ownerCustomerId: string
    let quoteId: string
    try {
      const quote = await resolveQuotes(container).retrieveQuoteOrThrow(payload.quote_id)
      ownerCustomerId = quote.owner_customer_id
      quoteId = quote.id
    } catch (error) {
      logCode(container, "warn", "QUOTE_NOTIFICATION_UNKNOWN_QUOTE", {
        quote_id: payload.quote_id,
        reason: errorCodeOf(error),
      })
      return
    }

    const to = await readCustomerEmail(container, ownerCustomerId)
    if (!to) {
      logCode(container, "warn", "QUOTE_NOTIFICATION_NO_RECIPIENT", {
        quote_id: quoteId,
      })
      return
    }

    const origin = readStorefrontOrigin(process.env.STORE_CORS)
    if (!origin) {
      logCode(container, "warn", "QUOTE_NOTIFICATION_NO_ACCOUNT_URL", {
        quote_id: quoteId,
      })
      return
    }

    const sent = await sendQuoteNotification(container, {
      to,
      moment: payload.moment,
      quote_id: quoteId,
      account_url: buildQuoteAccountUrl(origin),
      revision: payload.revision,
      receiver_id: ownerCustomerId,
    })

    logCode(container, "info", "QUOTE_NOTIFICATION_SENT", {
      quote_id: quoteId,
      moment: payload.moment,
      template: sent.template,
      revision: payload.revision,
      notification_id: sent.id,
      status: sent.status,
    })
  } catch (error) {
    logCode(container, "warn", "QUOTE_NOTIFICATION_SUBSCRIBER_ERROR", {
      reason: errorCodeOf(error),
    })
  }
}
