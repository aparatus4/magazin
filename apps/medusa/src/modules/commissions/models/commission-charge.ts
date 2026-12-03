import { model } from "@medusajs/framework/utils"

import { Commission } from "./commission"

/**
 * A deposit or balance charge.
 *
 * `status` mirrors what Medusa's Payment module reports, but it is **not**
 * payment truth: the guarded transitions re-read the authoritative Medusa
 * Payment through the charge's Payment Collection link before they advance
 * production (§8.7.3 H2–H5). `payment_collection_id` is the resolver;
 * `payment_id`/`provider_payment_id` are consistency checks only.
 */
export const CommissionCharge = model.define("commission_charge", {
  id: model.id().primaryKey(),
  purpose: model.enum(["deposit", "balance"]),
  status: model.enum([
    "requires_payment",
    "processing",
    "authorized",
    "captured",
    "partially_refunded",
    "refunded",
    "canceled",
    "expired",
    "mismatch",
    "mismatch_resolved",
  ]),
  amount_minor: model.number(),
  amount_captured_minor: model.number().nullable(),
  currency_code: model.text(),
  pricing_version: model.text(),
  pricing_snapshot: model.json(),
  snapshot_sha256: model.text(),
  payment_collection_id: model.text().nullable(),
  payment_session_id: model.text().nullable(),
  payment_id: model.text().nullable(),
  provider_payment_id: model.text().nullable(),
  commission_aggregate_version_at_creation: model.number(),
  paid_at: model.dateTime().nullable(),
  disputed_at: model.dateTime().nullable(),
  payment_hold: model.boolean().default(false),
  mismatch_resolved_at: model.dateTime().nullable(),
  commission: model.belongsTo(() => Commission, { mappedBy: "charges" }),
})
