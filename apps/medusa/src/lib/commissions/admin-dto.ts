import { z } from "zod"

import { CommissionStatusSchema } from "@forma/contracts/commission"

import type {
  CommissionAssetRow,
  CommissionChargeRow,
  CommissionEventRow,
  CommissionRow,
} from "../../modules/commissions/service"

/**
 * The Admin projection of a commission.
 *
 * Wider than the customer DTO (staff need the assignment, the private note, the
 * payment ids and the aggregate version to act), and still an allowlist: object
 * keys, staging/quarantine keys, signing tokens and checksums are never emitted,
 * because a browser tab is not an authorization boundary for a photo (§8.7.3 I9).
 *
 * `AdminCommissionDtoSchema.parse` is the last line, exactly like the customer
 * mapper: a projection that drifts from this contract fails in the handler
 * instead of shipping a shape the board does not expect.
 */

type WithTimestamps<T> = T & { created_at: Date; updated_at: Date }

const iso = z.string().datetime()
const isoNullable = iso.nullable()

const AdminAssetSchema = z
  .object({
    id: z.string(),
    public_asset_id: z.string(),
    role: z.enum(["source_photo", "proof", "final"]),
    display_filename: z.string(),
    content_type: z.string(),
    state: z.enum([
      "intent",
      "uploaded",
      "quarantined",
      "processing",
      "available",
      "rejected",
      "deleted",
      "expired",
    ]),
    virus_scan_state: z.enum(["pending", "clean", "infected", "error"]),
    byte_size: z.number().int().nonnegative().nullable(),
    claimed_byte_size: z.number().int().nonnegative(),
    proof_revision: z.number().int().nullable(),
    marketing_consent_version: z.string().nullable(),
    /**
     * Publication state (§9.6 item 2355). `preview_available` is computed from
     * the private `preview_key` and deliberately does not leak the key itself:
     * the board needs to know whether the Publish control can work, not where
     * the object lives.
     */
    marketing_published_at: isoNullable,
    marketing_display_name: z.string().nullable(),
    preview_available: z.boolean(),
    finalized_at: isoNullable,
  })
  .strict()

const AdminEventSchema = z
  .object({
    id: z.string(),
    event_type: z.string(),
    from_status: CommissionStatusSchema.nullable(),
    to_status: CommissionStatusSchema.nullable(),
    actor_type: z.enum(["customer", "user", "system", "worker"]),
    actor_id: z.string().nullable(),
    public_message: z.string().nullable(),
    private_note: z.string().nullable(),
    aggregate_version: z.number().int(),
    proof_revision: z.number().int(),
    created_at: iso,
  })
  .strict()

const AdminChargeSchema = z
  .object({
    id: z.string(),
    purpose: z.enum(["deposit", "balance"]),
    status: z.enum([
      "requires_payment",
      "processing",
      "authorized",
      "captured",
      "partially_refunded",
      "refunded",
      "canceled",
      "expired",
      "mismatch",
      "mismatch_resolved",
    ]),
    amount_minor: z.number().int(),
    amount_captured_minor: z.number().int().nullable(),
    currency_code: z.string(),
    payment_collection_id: z.string().nullable(),
    provider_payment_id: z.string().nullable(),
    commission_aggregate_version_at_creation: z.number().int(),
    paid_at: isoNullable,
    disputed_at: isoNullable,
    mismatch_resolved_at: isoNullable,
    payment_hold: z.boolean(),
  })
  .strict()

export const AdminCommissionDtoSchema = z
  .object({
    id: z.string(),
    status: CommissionStatusSchema,
    owner_customer_id: z.string(),
    assigned_user_id: z.string().nullable(),
    subject_type: z.string(),
    style_key: z.string(),
    size_key: z.string(),
    finish_key: z.string(),
    plinth_key: z.string().nullable(),
    gift_note: z.string().nullable(),
    requested_deadline: isoNullable,
    aggregate_version: z.number().int(),
    proof_revision: z.number().int(),
    currency_code: z.string().nullable(),
    total_minor: z.number().int().nullable(),
    deposit_minor: z.number().int().nullable(),
    balance_minor: z.number().int().nullable(),
    pricing_version: z.string().nullable(),
    pricing_snapshot: z.unknown(),
    snapshot_sha256: z.string().nullable(),
    retention_deadline: isoNullable,
    assets: z.array(AdminAssetSchema),
    events: z.array(AdminEventSchema),
    charges: z.array(AdminChargeSchema),
    /**
     * The linked commerce records, as ids only.
     *
     * A charge's payment anchor is its Payment Collection; the *orders* that
     * money became are linked to the commission, and staff need to jump from a
     * charge to the order it paid. Ids are enough for a link, and ordering data
     * stays in the Order module rather than being copied into this projection.
     */
    order_ids: z.array(z.string()),
    cart_ids: z.array(z.string()),
    created_at: iso,
    updated_at: iso,
  })
  .strict()

export type AdminCommissionDto = z.infer<typeof AdminCommissionDtoSchema>

export const AdminCommissionSummarySchema = z
  .object({
    id: z.string(),
    status: CommissionStatusSchema,
    owner_customer_id: z.string(),
    assigned_user_id: z.string().nullable(),
    subject_type: z.string(),
    requested_deadline: isoNullable,
    currency_code: z.string().nullable(),
    total_minor: z.number().int().nullable(),
    aggregate_version: z.number().int(),
    proof_revision: z.number().int(),
    created_at: iso,
    updated_at: iso,
  })
  .strict()

export type AdminCommissionSummary = z.infer<
  typeof AdminCommissionSummarySchema
>

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function toIsoOrNull(value: Date | string | null): string | null {
  return value === null ? null : toIso(value)
}

function toAsset(row: CommissionAssetRow) {
  return {
    id: row.id,
    public_asset_id: row.public_asset_id,
    role: row.role,
    display_filename: row.display_filename,
    content_type: row.content_type,
    state: row.state,
    virus_scan_state: row.virus_scan_state,
    byte_size: row.byte_size,
    claimed_byte_size: row.claimed_byte_size,
    proof_revision: row.proof_revision,
    marketing_consent_version: row.marketing_consent_version,
    marketing_published_at: toIsoOrNull(row.marketing_published_at),
    marketing_display_name: row.marketing_display_name,
    preview_available: typeof row.preview_key === "string" && row.preview_key.length > 0,
    finalized_at: toIsoOrNull(row.finalized_at),
  }
}

function toEvent(row: CommissionEventRow) {
  const event = row as WithTimestamps<CommissionEventRow>
  return {
    id: event.id,
    event_type: event.event_type,
    from_status: event.from_status,
    to_status: event.to_status,
    actor_type: event.actor_type,
    actor_id: event.actor_id,
    public_message: event.public_message,
    private_note: event.private_note,
    aggregate_version: event.aggregate_version,
    proof_revision: event.proof_revision,
    created_at: toIso(event.created_at),
  }
}

function toCharge(row: CommissionChargeRow) {
  return {
    id: row.id,
    purpose: row.purpose,
    status: row.status,
    amount_minor: row.amount_minor,
    amount_captured_minor: row.amount_captured_minor,
    currency_code: row.currency_code,
    payment_collection_id: row.payment_collection_id,
    provider_payment_id: row.provider_payment_id,
    commission_aggregate_version_at_creation:
      row.commission_aggregate_version_at_creation,
    paid_at: toIsoOrNull(row.paid_at),
    disputed_at: toIsoOrNull(row.disputed_at),
    mismatch_resolved_at: toIsoOrNull(row.mismatch_resolved_at),
    payment_hold: row.payment_hold,
  }
}

export function toAdminCommissionDto(
  row: CommissionRow,
  assets: CommissionAssetRow[],
  events: CommissionEventRow[],
  charges: CommissionChargeRow[],
  links: { order_ids?: string[]; cart_ids?: string[] } = {}
): AdminCommissionDto {
  const commission = row as WithTimestamps<CommissionRow>
  return AdminCommissionDtoSchema.parse({
    id: commission.id,
    status: commission.status,
    owner_customer_id: commission.owner_customer_id,
    assigned_user_id: commission.assigned_user_id,
    subject_type: commission.subject_type,
    style_key: commission.style_key,
    size_key: commission.size_key,
    finish_key: commission.finish_key,
    plinth_key: commission.plinth_key,
    gift_note: commission.gift_note,
    requested_deadline: toIsoOrNull(commission.requested_deadline),
    aggregate_version: commission.aggregate_version,
    proof_revision: commission.proof_revision,
    currency_code: commission.currency_code,
    total_minor: commission.total_minor,
    deposit_minor: commission.deposit_minor,
    balance_minor: commission.balance_minor,
    pricing_version: commission.pricing_version,
    pricing_snapshot: commission.pricing_snapshot,
    snapshot_sha256: commission.snapshot_sha256,
    retention_deadline: toIsoOrNull(commission.retention_deadline),
    assets: assets.map(toAsset),
    events: events.map(toEvent),
    charges: charges.map(toCharge),
    order_ids: [...new Set(links.order_ids ?? [])],
    cart_ids: [...new Set(links.cart_ids ?? [])],
    created_at: toIso(commission.created_at),
    updated_at: toIso(commission.updated_at),
  })
}

export function toAdminCommissionSummary(
  row: CommissionRow
): AdminCommissionSummary {
  const commission = row as WithTimestamps<CommissionRow>
  return AdminCommissionSummarySchema.parse({
    id: commission.id,
    status: commission.status,
    owner_customer_id: commission.owner_customer_id,
    assigned_user_id: commission.assigned_user_id,
    subject_type: commission.subject_type,
    requested_deadline: toIsoOrNull(commission.requested_deadline),
    currency_code: commission.currency_code,
    total_minor: commission.total_minor,
    aggregate_version: commission.aggregate_version,
    proof_revision: commission.proof_revision,
    created_at: toIso(commission.created_at),
    updated_at: toIso(commission.updated_at),
  })
}
