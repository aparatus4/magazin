import { model } from "@medusajs/framework/utils"

import { MESH_UNITS } from "@forma/contracts/mesh-analysis"

import { Quote } from "./quote"
import { QuoteAsset } from "./quote-asset"

/**
 * One validated parser result (§9.7 items 2557/2559).
 *
 * Geometry columns are nullable because a rejected result has none: the parser
 * refuses a file before it has bounds, and writing zeros would let a review
 * screen show a 0 mm model as if it had been measured. The unique
 * `(asset, parser_version, input_sha256)` index is added in the module
 * migration — a replayed job must land on the same row, not an append.
 *
 * `schema_version` and `parser_version` are stored together so a result can
 * always be read by the contract that produced it.
 */
export const QuoteAnalysis = model.define("quote_analysis", {
  id: model.id().primaryKey(),
  job_id: model.text().unique(),
  input_sha256: model.text(),
  spec_revision: model.number(),
  schema_version: model.number(),
  parser_version: model.text(),
  analysis_state: model.enum(["valid", "review_required", "rejected"]),
  unit: model.enum([...MESH_UNITS]).nullable(),
  /** Millimetres and cubic millimetres are fractional; the counts below are not. */
  bounds_x_mm: model.float().nullable(),
  bounds_y_mm: model.float().nullable(),
  bounds_z_mm: model.float().nullable(),
  volume_mm3: model.float().nullable(),
  vertex_count: model.number().nullable(),
  triangle_count: model.number().nullable(),
  component_count: model.number().nullable(),
  watertight: model.boolean().nullable(),
  manifold: model.boolean().nullable(),
  /**
   * The parser's review reasons, canonical order (§9.7 item 2574).
   *
   * Only a `valid`/`review_required` result carries any; a rejected one has its
   * single code in `rejection_reason`. Stored as JSON because the read side
   * needs the list, not a count — the DTO projects it to the same allowlist
   * the parser used, so a hand-edited value cannot reach a client.
   */
  review_reasons: model.json().nullable(),
  rejection_reason: model.text().nullable(),
  completed_at: model.dateTime(),
  quote: model.belongsTo(() => Quote, { mappedBy: "analyses" }),
  asset: model.belongsTo(() => QuoteAsset, { mappedBy: "analyses" }),
})
