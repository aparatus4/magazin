import { REVIEW_STATUSES } from "@forma/contracts/review"
import { model } from "@medusajs/framework/utils"

/**
 * One verified review (§5.3 "Review module", §9.8 item 6).
 *
 * The row names **one bought thing**, and there are two kinds:
 *
 * - a catalogue line item, addressed by `(order_id, line_item_id)`;
 * - a portrait commission, addressed by `commission_id`.
 *
 * Whichever the row carries, the pair is what makes "verified" a fact rather
 * than a claim: the store route reads the order (or the commission) from its own
 * module, checks it belongs to the signed-in customer and that the object has
 * left the studio, and only then writes here. `verified` is therefore always
 * true — it exists so a report can filter on the column without re-deriving it,
 * not so a caller can set it.
 *
 * A commission is not addressed through its orders on purpose: it is priced in
 * two charges (deposit and balance), each of which is its own Medusa order, so
 * keying the review on an order line would let one piece be reviewed twice —
 * once per charge — and would make the "which order is it" question arbitrary.
 * `(order_id, line_item_id)` and `commission_id` are each unique, and exactly one
 * of them is set; the two partial unique indexes and the check live in the
 * migrations, because the DML cannot express them.
 *
 * `product_id` is nullable on purpose: a commission review is about a service,
 * not a catalogue product, and a null here is a fact ("this review is not about a
 * product"), not missing data. That null is also what keeps a commission out of
 * every product's rating band — the per-product summary filters on `product_id`.
 *
 * `customer_id` is never exposed publicly — the public DTO carries a first name
 * or "Verified customer" and nothing else.
 *
 * There is no `product_handle` column: a handle is a catalogue detail that
 * changes, so the read path resolves handles from the Product module at response
 * time instead of storing a snapshot that can rot.
 *
 * `created_at`/`updated_at`/`deleted_at` are implicit on every Medusa model and
 * must not be redeclared.
 */
export const Review = model.define("review", {
  id: model.id().primaryKey(),
  /** Set together with `line_item_id` for a catalogue review; null otherwise. */
  order_id: model.text().nullable(),
  line_item_id: model.text().nullable(),
  /** Set for a commission review; null for a catalogue one. */
  commission_id: model.text().nullable(),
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
