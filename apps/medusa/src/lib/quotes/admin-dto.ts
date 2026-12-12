import {
  AdminQuoteAssetDtoSchema,
  AdminQuoteDtoSchema,
  AdminQuoteEventDtoSchema,
  AdminQuoteSummaryDtoSchema,
  QUOTE_MODEL_CONTENT_TYPES,
  type AdminQuoteDto,
  type AdminQuoteSummaryDto,
  type QuoteModelContentType,
  type QuoteStatus,
} from "@forma/contracts/quote"

import type {
  QuoteAnalysisRow,
  QuoteAssetRow,
  QuoteEventRow,
  QuoteRow,
} from "../../modules/quotes/service"
import { toQuoteAnalysisDto } from "./dto"

/**
 * The staff projection of a quote (§9.7 item 2577).
 *
 * Wider than the customer DTO — staff need the owner, the assignment, the parse
 * counters and the audit trail — and still an allowlist. Object keys, staging
 * and quarantine keys, signing tokens and digests of private bytes are never
 * emitted: a dashboard tab is not an authorization boundary, and the only way
 * to read a model is the short-lived preview route, which checks state first.
 *
 * Every mapper ends in the contract's own `.parse`, exactly like the customer
 * mapper, so a column added to the row cannot leak by accident: it has to be
 * named here and added to the schema.
 */

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function toIsoStringOrNull(value: Date | string | null): string | null {
  return value === null ? null : toIsoString(value)
}

function canonicalContentType(value: string): QuoteModelContentType {
  const match = QUOTE_MODEL_CONTENT_TYPES.find((candidate) => candidate === value)
  // The write path derives this from the extension table; a miss means the row
  // was hand-edited. Fail loudly rather than invent a type.
  if (!match) throw new Error("quote asset carries a non-canonical content type")
  return match
}

export function toAdminQuoteAssetDto(row: QuoteAssetRow) {
  return AdminQuoteAssetDtoSchema.parse({
    id: row.id,
    public_asset_id: row.public_asset_id,
    display_filename: row.original_filename,
    extension: row.extension,
    content_type: canonicalContentType(row.declared_content_type),
    state: row.state,
    virus_scan_state: row.virus_scan_state,
    byte_size: row.byte_size,
    spec_revision: row.spec_revision,
    analysis_job_id: row.analysis_job_id,
    finalize_attempt_count: row.finalize_attempt_count,
    parse_attempt_count: row.parse_attempt_count,
    finalized_at: toIsoStringOrNull(row.finalized_at),
    created_at: toIsoString(row.created_at),
  })
}

export function toAdminQuoteEventDto(row: QuoteEventRow) {
  return AdminQuoteEventDtoSchema.parse({
    id: row.id,
    event_type: row.event_type,
    // The columns are free strings; the enum only holds status edges.
    from_status: row.from_status as QuoteStatus | null,
    to_status: row.to_status as QuoteStatus | null,
    actor_type: row.actor_type,
    public_message: row.public_message,
    private_note: row.private_note,
    aggregate_version: row.aggregate_version,
    spec_revision: row.spec_revision,
    created_at: toIsoString(row.created_at),
  })
}

export function toAdminQuoteSummaryDto(row: QuoteRow): AdminQuoteSummaryDto {
  return AdminQuoteSummaryDtoSchema.parse({
    id: row.id,
    status: row.status,
    owner_customer_id: row.owner_customer_id,
    assigned_staff_user_id: row.assigned_staff_user_id,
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

export function toAdminQuoteDto(
  row: QuoteRow,
  assets: QuoteAssetRow[],
  events: QuoteEventRow[],
  analysis: QuoteAnalysisRow | null,
  links: { order_ids: string[]; cart_ids: string[] },
): AdminQuoteDto {
  return AdminQuoteDtoSchema.parse({
    id: row.id,
    status: row.status,
    owner_customer_id: row.owner_customer_id,
    assigned_staff_user_id: row.assigned_staff_user_id,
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
    assets: assets.map(toAdminQuoteAssetDto),
    events: events.map(toAdminQuoteEventDto),
    order_ids: links.order_ids,
    cart_ids: links.cart_ids,
    expires_at: toIsoStringOrNull(row.expires_at),
    accepted_at: toIsoStringOrNull(row.accepted_at),
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
  })
}
