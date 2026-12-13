import {
  CommissionDtoSchema,
  CommissionSummaryDtoSchema,
  type CommissionAssetDto,
  type CommissionChargeDto,
  type CommissionDto,
  type CommissionEventDto,
  type CommissionStatus,
  type CommissionSummaryDto,
} from "@forma/contracts/commission"

import type {
  CommissionAssetRow,
  CommissionChargeRow,
  CommissionEventRow,
  CommissionRow,
} from "../../modules/commissions/service"

/**
 * The customer-facing projection of a commission (safe DTO).
 *
 * Pure and allowlist-only: every emitted field is named here, so a column that
 * exists on the row but not in the contract — `staging_key`, `quarantine_key`,
 * `object_key`, `sha256`, `client_sha256_claim`, `provider_payment_id`, intent
 * tokens — can never reach the storefront. `CommissionDtoSchema.parse` is the
 * last line: a mapper that drifts from the contract fails here instead of
 * leaking a shape to a client.
 */

/**
 * The Row types in the service module predate the timestamps both entities
 * already carry; widening locally keeps that module untouched.
 */
type WithTimestamps<T> = T & { created_at: Date; updated_at: Date }

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function toIsoStringOrNull(value: Date | string | null): string | null {
  return value === null ? null : toIsoString(value)
}

function toAssetDto(row: CommissionAssetRow): CommissionAssetDto {
  const asset = row as WithTimestamps<CommissionAssetRow>
  return {
    id: asset.id,
    public_asset_id: asset.public_asset_id,
    role: asset.role,
    display_filename: asset.display_filename,
    content_type: asset.content_type,
    state: asset.state,
    virus_scan_state: asset.virus_scan_state,
    byte_size: asset.byte_size,
    finalized_at: toIsoStringOrNull(asset.finalized_at),
    created_at: toIsoString(asset.created_at),
    marketing_consent_version: asset.marketing_consent_version,
    marketing_published_at: toIsoStringOrNull(asset.marketing_published_at),
  }
}

function toEventDto(row: CommissionEventRow): CommissionEventDto {
  const event = row as WithTimestamps<CommissionEventRow>
  return {
    id: event.id,
    event_type: event.event_type,
    // The column is a free string; the enum only holds status edges.
    from_status: event.from_status as CommissionStatus | null,
    to_status: event.to_status as CommissionStatus | null,
    actor_type: event.actor_type,
    public_message: event.public_message,
    aggregate_version: event.aggregate_version,
    proof_revision: event.proof_revision,
    created_at: toIsoString(event.created_at),
  }
}

function toChargeDto(row: CommissionChargeRow): CommissionChargeDto {
  return {
    id: row.id,
    purpose: row.purpose,
    status: row.status,
    amount_minor: row.amount_minor,
    currency_code: row.currency_code,
    paid_at: toIsoStringOrNull(row.paid_at),
  }
}

export function toCommissionSummary(row: CommissionRow): CommissionSummaryDto {
  const commission = row as WithTimestamps<CommissionRow>
  return CommissionSummaryDtoSchema.parse({
    id: commission.id,
    status: commission.status,
    subject_type: commission.subject_type,
    style_key: commission.style_key,
    size_key: commission.size_key,
    finish_key: commission.finish_key,
    plinth_key: commission.plinth_key,
    requested_deadline: toIsoStringOrNull(commission.requested_deadline),
    aggregate_version: commission.aggregate_version,
    proof_revision: commission.proof_revision,
    pricing: commission.pricing_snapshot,
    created_at: toIsoString(commission.created_at),
    updated_at: toIsoString(commission.updated_at),
  })
}

export function toCommissionDto(
  row: CommissionRow,
  assets: CommissionAssetRow[],
  events: CommissionEventRow[],
  charges: CommissionChargeRow[]
): CommissionDto {
  const commission = row as WithTimestamps<CommissionRow>
  return CommissionDtoSchema.parse({
    id: commission.id,
    status: commission.status,
    subject_type: commission.subject_type,
    style_key: commission.style_key,
    size_key: commission.size_key,
    finish_key: commission.finish_key,
    plinth_key: commission.plinth_key,
    gift_note: commission.gift_note,
    requested_deadline: toIsoStringOrNull(commission.requested_deadline),
    aggregate_version: commission.aggregate_version,
    proof_revision: commission.proof_revision,
    pricing: commission.pricing_snapshot,
    assets: assets.map((asset) => toAssetDto(asset)),
    events: events.map((event) => toEventDto(event)),
    charges: charges.map((charge) => toChargeDto(charge)),
    created_at: toIsoString(commission.created_at),
    updated_at: toIsoString(commission.updated_at),
  })
}
