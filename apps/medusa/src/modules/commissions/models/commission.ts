import { model } from "@medusajs/framework/utils"

import { COMMISSION_STATUSES } from "@forma/contracts/commission"

import { CommissionAsset } from "./commission-asset"
import { CommissionCharge } from "./commission-charge"
import { CommissionEvent } from "./commission-event"

/**
 * The commission aggregate.
 *
 * Counters are server-owned: `aggregate_version` is the compare-and-set token
 * every state mutation carries (§8.7.3 G4/G5) and `proof_revision` identifies
 * the exact proof a customer approved. `owner_customer_id` is a denormalised
 * authorization index written only by `create-commission` from the
 * authenticated request context — never from a request body (§8.7.3 G2).
 */
export const Commission = model.define("commission", {
  id: model.id().primaryKey(),
  owner_customer_id: model.text(),
  status: model.enum([...COMMISSION_STATUSES]),
  subject_type: model.text(),
  style_key: model.text(),
  size_key: model.text(),
  finish_key: model.text(),
  plinth_key: model.text().nullable(),
  gift_note: model.text().nullable(),
  requested_deadline: model.dateTime().nullable(),
  assigned_user_id: model.text().nullable(),
  /**
   * The browser's anonymous analytics id (D-42), copied from the brief when the
   * visitor consented to analytics; null otherwise.
   *
   * It is written once and never exposed: no DTO projects it, the Admin board
   * does not render it and no route accepts it as a query. Its only reader is
   * the analytics subscriber, which uses it to attribute the server-side payment
   * events to the same visitor whose browser events started the funnel.
   */
  analytics_id: model.text().nullable(),
  aggregate_version: model.number().default(1),
  proof_revision: model.number().default(0),
  pricing_version: model.text().nullable(),
  currency_code: model.text().nullable(),
  total_minor: model.number().nullable(),
  deposit_minor: model.number().nullable(),
  balance_minor: model.number().nullable(),
  pricing_snapshot: model.json().nullable(),
  snapshot_sha256: model.text().nullable(),
  retention_deadline: model.dateTime().nullable(),
  assets: model.hasMany(() => CommissionAsset, { mappedBy: "commission" }),
  events: model.hasMany(() => CommissionEvent, { mappedBy: "commission" }),
  charges: model.hasMany(() => CommissionCharge, { mappedBy: "commission" }),
})
