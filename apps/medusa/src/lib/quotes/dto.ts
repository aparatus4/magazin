import {
  QUOTE_MODEL_CONTENT_TYPES,
  QuoteAnalysisDtoSchema,
  QuoteDtoSchema,
  QuoteSummaryDtoSchema,
  type QuoteAnalysisDto,
  type QuoteAssetDto,
  type QuoteDto,
  type QuoteEventDto,
  type QuoteModelContentType,
  type QuoteStatus,
  type QuoteSummaryDto,
} from "@forma/contracts/quote"
import {
  MESH_REVIEW_REASONS,
  type MeshReviewReason,
} from "@forma/contracts/mesh-analysis"

import type {
  QuoteAnalysisRow,
  QuoteAssetRow,
  QuoteEventRow,
  QuoteRow,
} from "../../modules/quotes/service"

/**
 * The customer-facing projection of a quote (§9.7 item 2555/2562).
 *
 * Pure and allowlist-only, like the commission DTO: every emitted field is named
 * here, so a column that exists on the row but not in the contract — `staging_key`,
 * `quarantine_key`, `sha256`, `client_sha256_claim`, `analysis_job_id`,
 * `idempotency_key`, `assigned_staff_user_id`, `owner_customer_id`, every parse
 * counter — can never reach the storefront. Each mapper ends in the contract's
 * own `.parse`, so a projection that drifts fails here instead of leaking a
 * shape to a client.
 */

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function toIsoStringOrNull(value: Date | string | null): string | null {
  return value === null ? null : toIsoString(value)
}

function canonicalContentType(value: string): QuoteModelContentType {
  const match = QUOTE_MODEL_CONTENT_TYPES.find((candidate) => candidate === value)
  // The write path derives this from the extension table, so a miss means the
  // row was hand-edited. Fail loudly rather than invent a type.
  if (!match) throw new Error(`quote asset carries a non-canonical content type`)
  return match
}

/**
 * The persisted review reasons, narrowed to the contract's vocabulary.
 *
 * Unknown codes are dropped rather than passed through: the DTO schema is
 * strict, so one hand-edited value would otherwise null the whole analysis —
 * hiding a real 20 mm model behind a typo. The canonical order comes from the
 * contract tuple, so the stored order cannot leak to a client.
 */
function readReviewReasons(value: unknown): MeshReviewReason[] {
  if (!Array.isArray(value)) return []
  const present = new Set(value.filter((item): item is string => typeof item === "string"))
  return MESH_REVIEW_REASONS.filter((reason) => present.has(reason))
}

export function toQuoteAssetDto(row: QuoteAssetRow): QuoteAssetDto {
  return {
    id: row.id,
    public_asset_id: row.public_asset_id,
    display_filename: row.original_filename,
    extension: row.extension,
    content_type: canonicalContentType(row.declared_content_type),
    state: row.state,
    virus_scan_state: row.virus_scan_state,
    byte_size: row.byte_size,
    spec_revision: row.spec_revision,
    finalized_at: toIsoStringOrNull(row.finalized_at),
    created_at: toIsoString(row.created_at),
  }
}

/**
 * The validated analysis, or null when there is nothing honest to show.
 *
 * A rejected result carries its code and nothing else — no bounds, no volume —
 * because inventing geometry for a file the parser refused is exactly the
 * fabricated price §9.7 forbids. A result row that is missing a geometry fact
 * the contract requires projects as null rather than as a zero-filled shape.
 *
 * `reasons` is the parser's own review vocabulary, persisted by item 2574 and
 * filtered through the contract's allowlist here. A row with no reasons (a
 * clean file, or one written before the column existed) projects `[]` — "no
 * reason recorded" — never a reason re-derived from flags after the fact.
 */
export function toQuoteAnalysisDto(row: QuoteAnalysisRow | null): QuoteAnalysisDto | null {
  if (row === null) return null

  if (row.analysis_state === "rejected") {
    if (!row.rejection_reason) return null
    const parsed = QuoteAnalysisDtoSchema.safeParse({
      parser_version: row.parser_version,
      spec_revision: row.spec_revision,
      result: "rejected",
      reason: row.rejection_reason,
    })
    return parsed.success ? parsed.data : null
  }

  if (
    !row.unit ||
    row.bounds_x_mm === null ||
    row.bounds_y_mm === null ||
    row.bounds_z_mm === null ||
    row.volume_mm3 === null ||
    row.vertex_count === null ||
    row.triangle_count === null ||
    row.component_count === null ||
    row.watertight === null ||
    row.manifold === null
  ) {
    return null
  }

  const parsed = QuoteAnalysisDtoSchema.safeParse({
    parser_version: row.parser_version,
    spec_revision: row.spec_revision,
    result: row.analysis_state,
    unit: row.unit,
    bounds_mm: { x: row.bounds_x_mm, y: row.bounds_y_mm, z: row.bounds_z_mm },
    volume_mm3: row.volume_mm3,
    vertex_count: row.vertex_count,
    triangle_count: row.triangle_count,
    component_count: row.component_count,
    watertight: row.watertight,
    manifold: row.manifold,
    reasons: readReviewReasons(row.review_reasons),
  })
  return parsed.success ? parsed.data : null
}

export function toQuoteEventDto(row: QuoteEventRow): QuoteEventDto {
  return {
    id: row.id,
    event_type: row.event_type,
    // The columns are free strings; the enum only holds status edges.
    from_status: row.from_status as QuoteStatus | null,
    to_status: row.to_status as QuoteStatus | null,
    actor_type: row.actor_type,
    public_message: row.public_message,
    aggregate_version: row.aggregate_version,
    spec_revision: row.spec_revision,
    created_at: toIsoString(row.created_at),
  }
}

export function toQuoteSummary(row: QuoteRow): QuoteSummaryDto {
  return QuoteSummaryDtoSchema.parse({
    id: row.id,
    status: row.status,
    process_key: row.process_key,
    material_key: row.material_key,
    finish_key: row.finish_key,
    quantity: row.quantity,
    aggregate_version: row.aggregate_version,
    spec_revision: row.spec_revision,
    pricing: row.pricing_snapshot,
    expires_at: toIsoStringOrNull(row.expires_at),
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
  })
}

export function toQuoteDto(
  row: QuoteRow,
  assets: QuoteAssetRow[],
  events: QuoteEventRow[],
  analysis: QuoteAnalysisRow | null,
): QuoteDto {
  return QuoteDtoSchema.parse({
    id: row.id,
    status: row.status,
    process_key: row.process_key,
    material_key: row.material_key,
    finish_key: row.finish_key,
    quantity: row.quantity,
    infill_percent: row.infill_percent,
    layer_height_mm: row.layer_height_mm,
    customer_notes: row.customer_notes,
    aggregate_version: row.aggregate_version,
    spec_revision: row.spec_revision,
    // The pair travels together or not at all; the contract refines it.
    pricing: row.pricing_snapshot,
    pricing_snapshot_sha256: row.snapshot_sha256,
    analysis: toQuoteAnalysisDto(analysis),
    assets: assets.map((asset) => toQuoteAssetDto(asset)),
    events: events.map((event) => toQuoteEventDto(event)),
    expires_at: toIsoStringOrNull(row.expires_at),
    accepted_at: toIsoStringOrNull(row.accepted_at),
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
  })
}
