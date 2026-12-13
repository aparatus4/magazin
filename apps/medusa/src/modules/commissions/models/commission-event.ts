import { model } from "@medusajs/framework/utils"

import { Commission } from "./commission"

/**
 * Append-only audit trail. Every state mutation, proof action and payment
 * reconciliation appends exactly one row inside the same transaction as the
 * change it records (§8.7.3 G4).
 *
 * `payment_event_key` is unique when present: it deduplicates Medusa capture /
 * refund identities so a repeated subscriber delivery or an overlapping
 * reconciler tick cannot double-apply (§8.7.3 H5).
 */
export const CommissionEvent = model.define("commission_event", {
  id: model.id().primaryKey(),
  event_type: model.text(),
  from_status: model.text().nullable(),
  to_status: model.text().nullable(),
  actor_type: model.enum(["customer", "user", "system", "worker"]),
  actor_id: model.text().nullable(),
  payment_event_key: model.text().unique().nullable(),
  public_message: model.text().nullable(),
  private_note: model.text().nullable(),
  aggregate_version: model.number(),
  proof_revision: model.number(),
  commission: model.belongsTo(() => Commission, { mappedBy: "events" }),
})
