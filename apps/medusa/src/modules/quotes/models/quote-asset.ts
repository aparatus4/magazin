import { model } from "@medusajs/framework/utils"

import { QUOTE_ASSET_STATES } from "@forma/contracts/quote"

import { Quote } from "./quote"
import { QuoteAnalysis } from "./quote-analysis"

/**
 * One uploaded model file (§9.7 items 2557/2558).
 *
 * The row stores lifecycle facts and hashes — never bytes, and never a key
 * derived from the filename. Keys are server-generated opaque values
 * (`v1/quotes/{owner}/{public_asset_id}/{nonce}.{ext}`); `claimed_byte_size`
 * and `client_sha256_claim` are what the browser asserted, `byte_size` and
 * `sha256` are what the server measured at finalize (§8.7.3 A/B).
 *
 * The state tuple is imported from the contract rather than retyped, so a
 * lifecycle change moves the model and the customer projection together.
 */
export const QuoteAsset = model.define("quote_asset", {
  id: model.id().primaryKey(),
  public_asset_id: model.text().unique(),
  /** Phase 4 v1 accepts one role; the enum keeps room without a migration. */
  role: model.enum(["model"]),
  spec_revision: model.number(),
  /** Sanitized at intake; the stored name and the key are unrelated. */
  original_filename: model.text(),
  /**
   * `text`, not `model.enum`, with the allowlist held by a `check` constraint
   * in the migration.
   *
   * A Medusa DML enum value may not begin with a digit: `"3mf"` makes every
   * CLI that loads this module die inside `medusa db:generate` with
   * `Syntax Error: Invalid number, expected digit but got: "M"` — measured by
   * swapping in `threemf`, which loads. The contract still owns the tuple, the
   * database still refuses a fourth extension, and every read validates
   * through `QUOTE_MESH_EXTENSIONS`.
   */
  extension: model.text(),
  /**
   * The canonical type the server derived from the extension and signed into
   * the PUT. A browser-declared `Content-Type` that disagrees is refused, so
   * this column is server-owned (§9.7 item 2563).
   */
  declared_content_type: model.text(),
  staging_key: model.text().unique().nullable(),
  quarantine_key: model.text().unique().nullable(),
  claimed_byte_size: model.number(),
  byte_size: model.number().nullable(),
  client_sha256_claim: model.text().nullable(),
  sha256: model.text().nullable(),
  state: model.enum([...QUOTE_ASSET_STATES]),
  intent_expires_at: model.dateTime().nullable(),
  finalized_at: model.dateTime().nullable(),
  retention_deadline: model.dateTime().nullable(),
  sign_count: model.number().default(0),
  finalize_attempt_count: model.number().default(0),
  parse_attempt_count: model.number().default(0),
  /**
   * The parser job this asset is currently bound to. The enqueue workflow owns
   * the attempt counter (§9.7 item 2566); the worker never increments it.
   */
  analysis_job_id: model.text().nullable(),
  /**
   * Scanning is a precondition, not a substitute (§9.7 item 2558): only a
   * completed clean scan may move a file toward the parser, and the signature
   * version is stored with the verdict so an old database is visible later.
   */
  virus_scan_state: model
    .enum(["pending", "clean", "infected", "error"])
    .default("pending"),
  virus_scanner_version: model.text().nullable(),
  virus_scan_completed_at: model.dateTime().nullable(),
  quote: model.belongsTo(() => Quote, { mappedBy: "assets" }),
  analyses: model.hasMany(() => QuoteAnalysis, { mappedBy: "asset" }),
})
