import { model } from "@medusajs/framework/utils"

import { Commission } from "./commission"

/**
 * A single private media object attached to a commission.
 *
 * The row stores lifecycle and consent metadata only — never a filename-derived
 * key, never the bytes. Object keys are server-generated opaque values
 * (`v1/{module}/{owner}/{uuidv7}/{nonce}.{ext}`); `claimed_*` holds what the
 * browser said and `byte_size`/`sha256` hold what the worker measured
 * (§8.7.3 B/A, D-27).
 */
export const CommissionAsset = model.define("commission_asset", {
  id: model.id().primaryKey(),
  public_asset_id: model.text().unique(),
  role: model.enum(["source_photo", "proof", "final"]),
  staging_key: model.text().unique().nullable(),
  quarantine_key: model.text().unique().nullable(),
  object_key: model.text().unique().nullable(),
  display_filename: model.text(),
  content_type: model.text(),
  claimed_byte_size: model.number(),
  byte_size: model.number().nullable(),
  client_sha256_claim: model.text().nullable(),
  sha256: model.text().nullable(),
  state: model.enum([
    "intent",
    "uploaded",
    "quarantined",
    "processing",
    "available",
    "rejected",
    "deleted",
    "expired",
  ]),
  intent_expires_at: model.dateTime().nullable(),
  finalized_at: model.dateTime().nullable(),
  finalize_attempt_count: model.number().default(0),
  sign_count: model.number().default(0),
  virus_scan_state: model.enum(["pending", "clean", "infected", "error"]),
  virus_scanner_version: model.text().nullable(),
  virus_scan_completed_at: model.dateTime().nullable(),
  consent_version: model.text().nullable(),
  consent_at: model.dateTime().nullable(),
  marketing_consent_version: model.text().nullable(),
  marketing_consent_at: model.dateTime().nullable(),
  /**
   * The worker's normalized WebP preview (§9.6 item 2355, D-39). Private: it
   * exists for every clean asset but says nothing about publication.
   */
  preview_key: model.text().nullable(),
  /**
   * Publication state. Only a consent-checked publish writes these; the
   * derivative key equals `preview_key` because the published object *is* the
   * preview — no copy is made.
   */
  public_derivative_key: model.text().nullable(),
  marketing_published_at: model.dateTime().nullable(),
  marketing_display_name: model.text().nullable(),
  retention_deadline: model.dateTime().nullable(),
  /**
   * The proof revision this asset belongs to. The plan's DML list carries
   * `proof_revision` only on the commission, but approval has to name the exact
   * proof the customer saw: without this binding a replacement proof cannot
   * invalidate an in-flight approval (§8.7.3 G5). One additive column.
   */
  proof_revision: model.number().nullable(),
  commission: model.belongsTo(() => Commission, { mappedBy: "assets" }),
})
