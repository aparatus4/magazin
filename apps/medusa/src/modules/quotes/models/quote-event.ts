import { model } from "@medusajs/framework/utils"

import { Quote } from "./quote"

/**
 * Append-only audit trail (§9.7 items 2557/2559).
 *
 * Every state change, price revision and upload transition appends exactly one
 * row, inside the same transaction as the change it records — the Commission
 * precedent (§8.7.3 G4), and the reason `Quote` has no status history column.
 *
 * `from_status`/`to_status` are text rather than an enum on purpose: an audit
 * trail must stay readable after the status tuple is reordered or renamed, and
 * a database constraint on a history table turns a contract edit into a data
 * migration. Readers validate against `QUOTE_STATUSES`.
 *
 * `public_message` is the customer-visible reason. It is named for its audience
 * so the staff-private note the Admin screens will need (item 2577) cannot be
 * written into it by mistake.
 */
export const QuoteEvent = model.define("quote_event", {
  id: model.id().primaryKey(),
  event_type: model.text(),
  actor_type: model.enum(["customer", "user", "system", "worker"]),
  actor_id: model.text().nullable(),
  from_status: model.text().nullable(),
  to_status: model.text().nullable(),
  public_message: model.text().nullable(),
  /**
   * The staff note (§9.7 item 2577). Deliberately a second column rather than a
   * reuse of `public_message`: an internal remark about an ambiguous model is
   * not something the customer is shown, and two audiences in one field is how
   * one of them ends up reading the other's words.
   */
  private_note: model.text().nullable(),
  aggregate_version: model.number(),
  spec_revision: model.number(),
  occurred_at: model.dateTime(),
  quote: model.belongsTo(() => Quote, { mappedBy: "events" }),
})
