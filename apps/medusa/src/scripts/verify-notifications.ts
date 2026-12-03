import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

import { isEmailTransportConfigured } from "../lib/env"
import {
  COMMISSION_EMAIL_MOMENTS,
  COMMISSION_EMAIL_TEMPLATES,
  COMMISSION_STATUS_CHANGED_EVENT,
  buildCommissionAccountUrl,
  commissionNotificationKey,
  readStorefrontOrigin,
  resolveCommissionEmailMoment,
} from "../lib/commissions/notifications/policy"
import { sendCommissionNotification } from "../lib/commissions/notifications/dispatch"
import {
  COMMISSION_MOMENT_COPY,
  renderCommissionMomentTemplate,
} from "../modules/resend-notification/templates/commission-moment"
import {
  renderEmailTemplate,
  supportedEmailTemplates,
} from "../modules/resend-notification/templates"
import commissionNotificationSubscriber, {
  config as commissionNotificationSubscriberConfig,
} from "../subscribers/commission-notification"

import type { CommissionStatus } from "@forma/contracts/commission"

const failures: string[] = []

function check(condition: boolean, message: string) {
  if (!condition) failures.push(message)
}

type NotificationRow = {
  id: string
  to: string
  channel: string
  template: string | null
  data: Record<string, unknown> | null
  trigger_type: string | null
  resource_id: string | null
  resource_type: string | null
  receiver_id: string | null
  idempotency_key: string | null
  status: string
}

/** Every moment, with the edge that produces it. */
const MOMENT_EDGES: Array<{
  moment: keyof typeof COMMISSION_EMAIL_TEMPLATES
  from: CommissionStatus | null
  to: CommissionStatus
}> = [
  { moment: "brief_received", from: null, to: "brief_received" },
  { moment: "quote_ready", from: "review", to: "quote_sent" },
  { moment: "deposit_captured", from: "deposit_pending", to: "sculpting" },
  { moment: "proof_ready", from: "sculpting", to: "proof_sent" },
  { moment: "changes_requested", from: "proof_sent", to: "changes_requested" },
  { moment: "approval_recorded", from: "proof_sent", to: "approved" },
  { moment: "printing", from: "approved", to: "printing" },
  { moment: "balance_checkout", from: "finishing", to: "balance_pending" },
  { moment: "shipped", from: "balance_pending", to: "shipped" },
  // A zero-balance commission ships straight from finishing.
  { moment: "shipped", from: "finishing", to: "shipped" },
]

/** Edges that must stay quiet: internal triage, the artist restarting, cancels. */
const SILENT_EDGES: Array<[CommissionStatus, CommissionStatus]> = [
  ["brief_received", "review"],
  ["quote_sent", "review"],
  ["changes_requested", "sculpting"],
  ["deposit_pending", "cancelled"],
  ["sculpting", "cancelled"],
  ["approved", "cancelled"],
]

const thrower = (fn: () => unknown): boolean => {
  try {
    fn()
    return false
  } catch {
    return true
  }
}

/**
 * Verifies the transactional email adapter and the commission stage emails
 * without sending real email.
 *
 * Renders every registered template, checks escaping and failure behaviour, and
 * dispatches notifications through Medusa's Notification Module using the local
 * `feed` provider — the same code path the commission subscriber calls, with a
 * channel that exists in this checkout. Resend is exercised only when a real
 * sender is configured; this script never calls the Resend API.
 */
export default async function verifyNotifications({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const brand = { storeName: "FORMA", storeUrl: "https://forma.example" }
  const orderId = "order_verify_123"

  /* ---------------------------------------------------------------- *
   * Order template (pre-existing contract)
   * ---------------------------------------------------------------- */

  check(
    supportedEmailTemplates.includes("order-created-template"),
    "order-created-template is not registered",
  )

  const rendered = renderEmailTemplate(
    "order-created-template",
    { order_id: orderId },
    brand,
  )
  check(rendered.subject.includes("FORMA"), "order email subject is missing the brand")
  check(rendered.html.includes(orderId), "order email HTML is missing the order reference")
  check(rendered.text.includes(orderId), "order email text is missing the order reference")

  const injected = renderEmailTemplate(
    "order-created-template",
    { order_id: '<script>alert("x")</script>' },
    brand,
  )
  check(
    !injected.html.includes("<script>"),
    "order email HTML did not escape the order reference",
  )

  let unknownTemplateFailed = false
  try {
    renderEmailTemplate("unknown-template", {}, brand)
  } catch {
    unknownTemplateFailed = true
  }
  check(unknownTemplateFailed, "an unknown email template did not fail")

  /* ---------------------------------------------------------------- *
   * Commission moments (§9.6)
   * ---------------------------------------------------------------- */

  // The copy table and the moment table are two independent declarations of the
  // same nine things; a tripwire beats discovering the drift at send time.
  check(
    JSON.stringify(Object.keys(COMMISSION_MOMENT_COPY).sort()) ===
      JSON.stringify([...COMMISSION_EMAIL_MOMENTS].sort()),
    "COMMISSION_MOMENT_COPY does not cover exactly the nine moments",
  )

  const commissionTemplates = supportedEmailTemplates.filter((name) =>
    name.startsWith("commission-"),
  )
  check(
    commissionTemplates.length === COMMISSION_EMAIL_MOMENTS.length,
    `expected ${COMMISSION_EMAIL_MOMENTS.length} commission templates, found ${commissionTemplates.length}`,
  )

  for (const moment of COMMISSION_EMAIL_MOMENTS) {
    const name = COMMISSION_EMAIL_TEMPLATES[moment]
    check(
      supportedEmailTemplates.includes(name),
      `template ${name} for moment ${moment} is not registered`,
    )
  }

  check(
    commissionNotificationSubscriberConfig.event?.includes(COMMISSION_STATUS_CHANGED_EVENT) ??
      false,
    `the subscriber does not listen for ${COMMISSION_STATUS_CHANGED_EVENT}`,
  )

  const commissionId = "01J9VERIFY0000000000000000"
  const accountUrl = buildCommissionAccountUrl("https://forma.test", commissionId)

  for (const { moment } of MOMENT_EDGES) {
    const template = COMMISSION_EMAIL_TEMPLATES[moment]
    let email

    try {
      email = renderEmailTemplate(
        template,
        { commission_id: commissionId, account_url: accountUrl },
        brand,
      )
    } catch (error) {
      failures.push(
        `template ${template} threw while rendering a valid payload: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      continue
    }

    check(email.subject.length > 0, `${template} rendered an empty subject`)
    check(
      email.subject.length <= 140,
      `${template} subject is ${email.subject.length} characters`,
    )
    check(email.html.includes(commissionId), `${template} HTML is missing the commission id`)
    check(email.text.includes(commissionId), `${template} text is missing the commission id`)
    check(email.html.includes(accountUrl), `${template} HTML is missing the account link`)
    check(email.text.includes(accountUrl), `${template} text is missing the account link`)

    // One link, and it is the account page: nothing else in a stage email is
    // allowed to be clickable (§8.7.3 I9 — no signed URL ever leaves by email).
    check(
      (email.text.match(/https?:\/\//g) ?? []).length === 1,
      `${template} text carries more than the account link`,
    )

    // Nothing that could only come from the private asset pipeline.
    for (const forbidden of [
      "object_key",
      "quarantine",
      "staging",
      "X-Amz",
      "r2.dev",
      "signed",
    ]) {
      check(
        !email.html.toLowerCase().includes(forbidden.toLowerCase()),
        `${template} HTML mentions "${forbidden}"`,
      )
    }
  }

  // Refusals: the template must not render a link or id it cannot trust.
  const orderTemplateRefusals: Array<[string, Record<string, unknown>]> = [
    ["a missing account_url", { commission_id: commissionId }],
    [
      "a javascript: account_url",
      { commission_id: commissionId, account_url: "javascript:alert(1)" },
    ],
    [
      "a relative account_url",
      { commission_id: commissionId, account_url: "/ro/account/commissions/x" },
    ],
    [
      "a link to another commission",
      {
        commission_id: commissionId,
        account_url: `https://forma.test/ro/account/commissions/01J9OTHER0000000000000000`,
      },
    ],
    [
      "a commission id that is not an id",
      {
        commission_id: '<script>alert("x")</script>',
        account_url: accountUrl,
      },
    ],
  ]
  const renderProof = renderCommissionMomentTemplate("proof_ready")
  for (const [label, data] of orderTemplateRefusals) {
    check(
      thrower(() => renderProof(data, brand)),
      `the commission template accepted ${label}`,
    )
  }

  // Policy: the nine moments, the silent edges, the key and the link builder.
  for (const { moment, from, to } of MOMENT_EDGES) {
    check(
      resolveCommissionEmailMoment({ from_status: from, to_status: to }) === moment,
      `${from ?? "created"}>${to} should be moment ${moment}`,
    )
  }
  for (const [from, to] of SILENT_EDGES) {
    check(
      resolveCommissionEmailMoment({ from_status: from, to_status: to }) === null,
      `${from}>${to} must not send an email`,
    )
  }

  const keyA = commissionNotificationKey({
    commission_id: commissionId,
    moment: "proof_ready",
    revision: 4,
  })
  check(
    keyA ===
      commissionNotificationKey({
        commission_id: commissionId,
        moment: "proof_ready",
        revision: 4,
      }),
    "the notification key is not stable for the same (commission, moment, revision)",
  )
  check(
    keyA !==
      commissionNotificationKey({
        commission_id: commissionId,
        moment: "proof_ready",
        revision: 5,
      }),
    "the notification key ignores the revision",
  )
  check(
    keyA !==
      commissionNotificationKey({
        commission_id: commissionId,
        moment: "printing",
        revision: 4,
      }),
    "the notification key ignores the moment",
  )

  check(
    readStorefrontOrigin("https://shop.forma.test,https://admin.forma.test") ===
      "https://shop.forma.test",
    "readStorefrontOrigin did not take the first CORS origin",
  )
  check(readStorefrontOrigin("*") === null, "readStorefrontOrigin accepted a wildcard")
  check(
    readStorefrontOrigin("http://shop.forma.test/app") === null,
    "readStorefrontOrigin accepted an origin with a path",
  )
  check(
    buildCommissionAccountUrl("https://forma.test/", commissionId) ===
      `https://forma.test/ro/account/commissions/${commissionId}`,
    "buildCommissionAccountUrl did not normalise a trailing slash",
  )

  /* ---------------------------------------------------------------- *
   * Live dispatch through the Notification Module (local feed provider)
   * ---------------------------------------------------------------- */

  // The resolved module service exposes `createNotifications` and
  // `deleteNotifications` only, so rows are read back through the Query API.
  const notificationService = container.resolve(Modules.NOTIFICATION) as unknown as {
    deleteNotifications: (ids: string[]) => Promise<unknown>
  }
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const fixtureCommissionId = "01J9VERIFYNOTIFICATION000001"
  const fixtureUrl = buildCommissionAccountUrl("https://forma.test", fixtureCommissionId)
  const createdIds: string[] = []

  const NOTIFICATION_FIELDS = [
    "id",
    "to",
    "channel",
    "template",
    "data",
    "trigger_type",
    "resource_id",
    "resource_type",
    "receiver_id",
    "idempotency_key",
    "status",
  ]

  const listNotifications = async (filters: Record<string, unknown>) => {
    const { data } = await query.graph({
      entity: "notification",
      fields: NOTIFICATION_FIELDS,
      filters,
    })
    return (data ?? []) as NotificationRow[]
  }

  const listByKey = (key: string) => listNotifications({ idempotency_key: key })

  const firstSend = await sendCommissionNotification(container, {
    to: "dev@localhost",
    moment: "proof_ready",
    commission_id: fixtureCommissionId,
    account_url: fixtureUrl,
    revision: 3,
    channel: "feed",
  })
  createdIds.push(firstSend.id)

  check(firstSend.status === "success", `feed dispatch answered status ${firstSend.status}`)
  check(
    firstSend.template === COMMISSION_EMAIL_TEMPLATES.proof_ready,
    `feed dispatch used template ${firstSend.template}`,
  )

  const firstRows = await listByKey(firstSend.idempotency_key)
  check(firstRows.length === 1, `the first send stored ${firstRows.length} rows, expected 1`)
  const stored = firstRows[0]
  if (stored) {
    check(stored.channel === "feed", `stored channel is ${stored.channel}`)
    check(
      stored.trigger_type === COMMISSION_STATUS_CHANGED_EVENT,
      `stored trigger_type is ${stored.trigger_type}`,
    )
    check(
      stored.resource_id === fixtureCommissionId && stored.resource_type === "commission",
      "the stored notification does not name the commission",
    )
    check(
      JSON.stringify(Object.keys(stored.data ?? {}).sort()) ===
        JSON.stringify(["account_url", "commission_id"]),
      `the stored payload carries unexpected keys: ${Object.keys(stored.data ?? {}).join(", ")}`,
    )
  }

  const replay = await sendCommissionNotification(container, {
    to: "dev@localhost",
    moment: "proof_ready",
    commission_id: fixtureCommissionId,
    account_url: fixtureUrl,
    revision: 3,
    channel: "feed",
  })
  check(
    replay.id === firstSend.id,
    "a replayed send created a second notification instead of reusing the first",
  )
  check(
    (await listByKey(firstSend.idempotency_key)).length === 1,
    "a replayed send stored a second notification row",
  )

  const nextRevision = await sendCommissionNotification(container, {
    to: "dev@localhost",
    moment: "proof_ready",
    commission_id: fixtureCommissionId,
    account_url: fixtureUrl,
    revision: 4,
    channel: "feed",
  })
  createdIds.push(nextRevision.id)
  check(
    nextRevision.id !== firstSend.id &&
      nextRevision.idempotency_key !== firstSend.idempotency_key,
    "a later revision reused the previous deduplication key",
  )

  /* ---------------------------------------------------------------- *
   * Subscriber behaviour while the transport is absent
   * ---------------------------------------------------------------- */

  const transportConfigured = isEmailTransportConfigured({
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    RESEND_FROM: process.env.RESEND_FROM,
  })

  let subscriberThrew = false
  try {
    // A malformed payload, an unmapped edge and an email moment: the subscriber
    // must survive all three. While Resend is unconfigured it must also write
    // nothing — an `email` channel notification would fail at the provider.
    await commissionNotificationSubscriber({
      event: { name: COMMISSION_STATUS_CHANGED_EVENT, data: {} },
      container,
      pluginOptions: {},
    } as unknown as Parameters<typeof commissionNotificationSubscriber>[0])

    await commissionNotificationSubscriber({
      event: {
        name: COMMISSION_STATUS_CHANGED_EVENT,
        data: {
          commission_id: fixtureCommissionId,
          from_status: "sculpting",
          to_status: "proof_sent",
          revision: 99,
        },
      },
      container,
      pluginOptions: {},
    } as unknown as Parameters<typeof commissionNotificationSubscriber>[0])
  } catch (error) {
    subscriberThrew = true
    failures.push(
      `the commission notification subscriber threw: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
  }

  if (!transportConfigured) {
    const rows = await listNotifications({ resource_id: fixtureCommissionId })
    check(
      rows.length === createdIds.length,
      `the subscriber wrote ${rows.length - createdIds.length} notification(s) with no transport configured`,
    )
  }

  for (const id of createdIds) {
    await notificationService.deleteNotifications([id])
  }

  const leftovers = await listByKey(firstSend.idempotency_key)
  check(leftovers.length === 0, "the verifier left notification fixtures behind")

  if (failures.length) {
    for (const failure of failures) logger.error(`FAIL: ${failure}`)
    throw new Error(
      `Notification verification failed with ${failures.length} issue(s).`,
    )
  }

  logger.info(
    `Notification verification passed: ${supportedEmailTemplates.length} template(s) ` +
      `(${COMMISSION_EMAIL_MOMENTS.length} commission moments), local feed dispatch, ` +
      `deduplication by (commission, moment, revision). Resend ${
        transportConfigured
          ? "is configured"
          : "is not configured (local development — commission emails are skipped, not failed)"
      }.`,
  )
}
