import { model } from "@medusajs/framework/utils"

import { QUOTE_STATUSES } from "@forma/contracts/quote"

import { QuoteAnalysis } from "./quote-analysis"
import { QuoteAsset } from "./quote-asset"
import { QuoteEvent } from "./quote-event"

/**
 * The quote aggregate (§9.7 items 2556/2557).
 *
 * Two counters, deliberately not one (§9.7 item 2584): `aggregate_version` is
 * the compare-and-set token every state change carries, `spec_revision` names
 * the uploaded model plus print options plus price snapshot the customer is
 * looking at. Accepting a quote compares both, so a replacement file cannot
 * ride an approval given for the old one.
 *
 * `owner_customer_id` is a denormalised authorization index written only from
 * the authenticated request context, never from a request body. The row holds
 * a price snapshot and its digest; it never holds a payment credential.
 */
export const Quote = model.define("quote", {
  id: model.id().primaryKey(),
  owner_customer_id: model.text(),
  status: model.enum([...QUOTE_STATUSES]),
  process_key: model.text(),
  material_key: model.text(),
  finish_key: model.text(),
  quantity: model.number(),
  /** Percent and millimetres are fractional, so both are `real`, not integer. */
  infill_percent: model.float().nullable(),
  layer_height_mm: model.float().nullable(),
  customer_notes: model.text().nullable(),
  aggregate_version: model.number().default(1),
  spec_revision: model.number().default(1),
  /** RON-only checkout (§2.1 D-11); the workflow sets it, the default is the launch currency. */
  currency_code: model.text().default("ron"),
  total_minor: model.number().nullable(),
  pricing_version: model.text().nullable(),
  /**
   * Versioned pricing inputs and result, validated by the shared strict schema
   * before it is written. `snapshot_sha256` is what acceptance echoes, so the
   * two are always written or left null together.
   */
  pricing_snapshot: model.json().nullable(),
  snapshot_sha256: model.text().nullable(),
  /** Staff assignment (§9.7 item 2577); an operator decision, never a customer one. */
  assigned_staff_user_id: model.text().nullable(),
  /**
   * The client's create idempotency key (§9.7 item 2561).
   *
   * A double-submitted brief returns the draft it already created instead of a
   * second one; the partial unique index in the module migration is on
   * `(owner_customer_id, idempotency_key)` and only where the key is present,
   * so a customer without a key is never blocked.
   */
  idempotency_key: model.text().nullable(),
  expires_at: model.dateTime().nullable(),
  accepted_at: model.dateTime().nullable(),
  converted_at: model.dateTime().nullable(),
  assets: model.hasMany(() => QuoteAsset, { mappedBy: "quote" }),
  analyses: model.hasMany(() => QuoteAnalysis, { mappedBy: "quote" }),
  events: model.hasMany(() => QuoteEvent, { mappedBy: "quote" }),
})
