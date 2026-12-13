import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

import {
  COMMISSION_EMAIL_TEMPLATES,
  commissionNotificationKey,
  type CommissionEmailMoment,
} from "./policy"

/**
 * One send, deduplicated by Medusa's own notification `idempotency_key`.
 *
 * The Notification module's `createNotifications` looks the key up first and
 * skips an entry that already exists with a status other than `failure`; the
 * table has a partial unique index on `idempotency_key` besides. That is where
 * §9.6's "deduplicate by (commission_id, event_type, revision)" is enforced —
 * not in a second table of our own.
 *
 * The payload is deliberately exhaustive rather than spread: the template reads
 * only `commission_id` and `account_url`, so no photo, key or signed URL can
 * travel further than this line.
 */
export type SendCommissionNotificationInput = {
  to: string
  moment: CommissionEmailMoment
  commission_id: string
  account_url: string
  /** The commission's `aggregate_version` at the event — the dedupe revision. */
  revision: number
  /** `feed` is the local provider the verifier proves the path with. */
  channel?: string
  receiver_id?: string | null
}

export type SentCommissionNotification = {
  id: string
  template: string
  idempotency_key: string
  status: string
  /** True when the key already existed and nothing was sent this time. */
  deduplicated: boolean
}

export async function sendCommissionNotification(
  container: MedusaContainer,
  input: SendCommissionNotificationInput,
): Promise<SentCommissionNotification> {
  const notificationService = container.resolve(Modules.NOTIFICATION)

  const template = COMMISSION_EMAIL_TEMPLATES[input.moment]
  const idempotencyKey = commissionNotificationKey({
    commission_id: input.commission_id,
    moment: input.moment,
    revision: input.revision,
  })

  const notification = (await notificationService.createNotifications({
    to: input.to,
    channel: input.channel ?? "email",
    template,
    data: {
      commission_id: input.commission_id,
      account_url: input.account_url,
    },
    trigger_type: "commission.status_changed",
    resource_id: input.commission_id,
    resource_type: "commission",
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

  // A dedupe hit returns nothing at all: the module processes only entries
  // whose key is new or previously failed, so the created list is empty. Read
  // the winner back by key instead of treating that as a failure.
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "notification",
    fields: ["id", "status"],
    filters: { idempotency_key: idempotencyKey },
  })
  const existing = (data?.[0] ?? null) as { id?: string; status?: string } | null

  if (!existing?.id) {
    throw new Error("Commission notification was not created.")
  }

  return {
    id: existing.id,
    template,
    idempotency_key: idempotencyKey,
    status: existing.status ?? "unknown",
    deduplicated: true,
  }
}
