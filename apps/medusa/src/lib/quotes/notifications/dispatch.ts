import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

import {
  QUOTE_EMAIL_TEMPLATES,
  quoteNotificationKey,
  type QuoteEmailMoment,
} from "./policy"

/**
 * One quote email, deduplicated by Medusa's own notification `idempotency_key`.
 *
 * The module skips a key that already exists with a status other than
 * `failure`, and the table carries a partial unique index besides — that is
 * where §9.7's deduplication requirement lives, not in a table of our own.
 *
 * The payload is exhaustive: the template reads `quote_id` and `account_url`
 * only, so no model, key, signed URL or price can travel further than this
 * line. `channel` exists so the verifier can prove the path with the local
 * `feed` provider while no real sender is configured.
 */
export type SendQuoteNotificationInput = {
  to: string
  moment: QuoteEmailMoment
  quote_id: string
  account_url: string
  /** The quote's `aggregate_version` at the event — the dedupe revision. */
  revision: number
  channel?: string
  receiver_id?: string | null
}

export type SentQuoteNotification = {
  id: string
  template: string
  idempotency_key: string
  status: string
  deduplicated: boolean
}

export async function sendQuoteNotification(
  container: MedusaContainer,
  input: SendQuoteNotificationInput,
): Promise<SentQuoteNotification> {
  const notificationService = container.resolve(Modules.NOTIFICATION)

  const template = QUOTE_EMAIL_TEMPLATES[input.moment]
  const idempotencyKey = quoteNotificationKey({
    quote_id: input.quote_id,
    moment: input.moment,
    revision: input.revision,
  })

  const notification = (await notificationService.createNotifications({
    to: input.to,
    channel: input.channel ?? "email",
    template,
    data: {
      quote_id: input.quote_id,
      account_url: input.account_url,
    },
    trigger_type: "quote.status_changed",
    resource_id: input.quote_id,
    resource_type: "quote",
    receiver_id: input.receiver_id ?? null,
    idempotency_key: idempotencyKey,
  })) as { id: string; status: string } | null

  if (notification?.id) {
    return {
      id: notification.id,
      template,
      idempotency_key: idempotencyKey,
      status: notification.status,
      deduplicated: false,
    }
  }

  // A dedupe hit returns nothing at all; read the winner back by key rather
  // than treating the empty list as a failure.
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "notification",
    fields: ["id", "status"],
    filters: { idempotency_key: idempotencyKey },
  })
  const existing = (data?.[0] ?? null) as { id?: string; status?: string } | null

  if (!existing?.id) {
    throw new Error("Quote notification was not created.")
  }

  return {
    id: existing.id,
    template,
    idempotency_key: idempotencyKey,
    status: existing.status ?? "unknown",
    deduplicated: true,
  }
}
