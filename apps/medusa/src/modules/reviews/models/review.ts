import { REVIEW_STATUSES } from "@forma/contracts/review"
import { model } from "@medusajs/framework/utils"

/**
 * One verified review (§5.3 "Review module", §9.8 item 6).
 *
 * The row is addressed by `(order_id, line_item_id)` because that pair is what
 * makes "verified" a fact rather than a claim: the store route reads the order
 * from the Order module, checks it belongs to the signed-in customer and that it
 * has shipped, and only then writes here. `verified` is therefore always true —
 * it exists so a report can filter on the column without re-deriving it, not so
 * a caller can set it.
 *
 * `product_id` is nullable on purpose: the printed service objects and portrait
 * commissions will attach reviews to a service rather than a catalogue product,
 * and a null here is a fact ("this review is not about a product"), not missing
 * data. `customer_id` is never exposed publicly — the public DTO carries a first
 * name or "Verified customer" and nothing else.
 *
 * There is no `product_handle` column: a handle is a catalogue detail that
 * changes, so the read path resolves handles from the Product module at response
 * time instead of storing a snapshot that can rot.
 *
 * `created_at`/`updated_at`/`deleted_at` are implicit on every Medusa model and
 * must not be redeclared. The unique `(order_id, line_item_id)` index is added
 * by hand in the migration — the DML cannot express it.
 */
export const Review = model.define("review", {
  id: model.id().primaryKey(),
  order_id: model.text(),
  line_item_id: model.text(),
  product_id: model.text().nullable(),
  customer_id: model.text(),
  rating: model.number(),
  title: model.text().nullable(),
  body: model.text(),
  status: model.enum([...REVIEW_STATUSES]).default("pending"),
  verified: model.boolean().default(true),
  published_at: model.dateTime().nullable(),
  moderated_by: model.text().nullable(),
  moderation_reason: model.text().nullable(),
  moderated_at: model.dateTime().nullable(),
})
