import { model } from "@medusajs/framework/utils"

/**
 * One photograph attached to a review (§9.8 item 6's last clause).
 *
 * A child of `Review` rather than a JSON column: a photo carries its own key,
 * dimensions and rights record, and `(review_id, position)` is a rule the
 * database can enforce — a column cannot. The row is addressed by the review,
 * so publishing the review is what makes the photo visible; there is no
 * per-photo status.
 *
 * `key` is the object key, kept because a reject erases the bytes and an erase
 * needs the exact name. `url` is the absolute public URL the storefront renders;
 * it is derived from the key and the configured public base at upload time, and
 * stored so a page never has to know the bucket layout. `rights_confirmed_at`
 * records the moment the uploader affirmed they took the photograph and may
 * publish it — the form cannot submit a photo without it.
 *
 * The stored object is always a re-encoded JPEG: the original bytes are decoded,
 * rotated, downscaled and re-encoded, which is what strips EXIF (a phone photo
 * carries GPS) and refuses a polyglot. `bytes`/`width`/`height` describe that
 * derivative, not the upload.
 */
export const ReviewPhoto = model.define("review_photo", {
  id: model.id().primaryKey(),
  review_id: model.text(),
  key: model.text(),
  url: model.text(),
  width: model.number(),
  height: model.number(),
  bytes: model.number(),
  content_type: model.text(),
  position: model.number(),
  rights_confirmed_at: model.dateTime(),
})
