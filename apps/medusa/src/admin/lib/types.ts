import type { CommissionStatus, StaffRole } from "@forma/contracts/commission"

/**
 * The shapes the board renders, written out rather than imported.
 *
 * The server owns these contracts: `AdminCommissionDtoSchema.parse` runs inside
 * every handler, so the response is validated before it leaves Medusa. The admin
 * bundle cannot import that module (it lives beside the DML models, database
 * columns and transactions), and pulling it into a browser bundle to reuse a type
 * would ship server code to staff browsers. So the projection is restated here.
 *
 * The cost is honest: a field renamed on the server does not break the build, it
 * renders as `undefined`. That is why the DTO is `.strict()` on the server and
 * why every read below is defensive about nulls.
 */

export type StaffMember = {
  id: string
  email: string | null
  first_name: string | null
  last_name: string | null
  roles: StaffRole[]
}

export type StaffDirectory = {
  staff: StaffMember[]
  count: number
  limit: number
  viewer: { id: string; roles: StaffRole[] }
}

export type CommissionSummary = {
  id: string
  status: CommissionStatus
  owner_customer_id: string
  assigned_user_id: string | null
  subject_type: string
  requested_deadline: string | null
  currency_code: string | null
  total_minor: number | null
  aggregate_version: number
  proof_revision: number
  created_at: string
  updated_at: string
}

export type CommissionAsset = {
  id: string
  public_asset_id: string
  role: "source_photo" | "proof" | "final"
  display_filename: string
  content_type: string
  state:
    | "intent"
    | "uploaded"
    | "quarantined"
    | "processing"
    | "available"
    | "rejected"
    | "deleted"
    | "expired"
  virus_scan_state: "pending" | "clean" | "infected" | "error"
  byte_size: number | null
  claimed_byte_size: number
  proof_revision: number | null
  marketing_consent_version: string | null
  marketing_published_at: string | null
  marketing_display_name: string | null
  preview_available: boolean
  finalized_at: string | null
}

export type CommissionEvent = {
  id: string
  event_type: string
  from_status: CommissionStatus | null
  to_status: CommissionStatus | null
  actor_type: "customer" | "user" | "system" | "worker"
  actor_id: string | null
  public_message: string | null
  private_note: string | null
  aggregate_version: number
  proof_revision: number
  created_at: string
}

export type CommissionCharge = {
  id: string
  purpose: "deposit" | "balance"
  status:
    | "requires_payment"
    | "processing"
    | "authorized"
    | "captured"
    | "partially_refunded"
    | "refunded"
    | "canceled"
    | "expired"
    | "mismatch"
    | "mismatch_resolved"
  amount_minor: number
  amount_captured_minor: number | null
  currency_code: string
  payment_collection_id: string | null
  provider_payment_id: string | null
  commission_aggregate_version_at_creation: number
  paid_at: string | null
  disputed_at: string | null
  mismatch_resolved_at: string | null
  payment_hold: boolean
}

export type CommissionDetail = CommissionSummary & {
  style_key: string
  size_key: string
  finish_key: string
  plinth_key: string | null
  gift_note: string | null
  deposit_minor: number | null
  balance_minor: number | null
  pricing_version: string | null
  pricing_snapshot: unknown
  snapshot_sha256: string | null
  retention_deadline: string | null
  assets: CommissionAsset[]
  events: CommissionEvent[]
  charges: CommissionCharge[]
  order_ids: string[]
  cart_ids: string[]
}

export type CommissionListResponse = {
  commissions: CommissionSummary[]
  count: number
  limit: number
  offset: number
}

export type CommissionDetailResponse = { commission: CommissionDetail }

export type CheckoutResult = {
  charge_id: string
  cart_id: string
  payment_collection_id: string
  payment_session_id: string | null
  amount_minor: number
  currency_code: string
  created: boolean
  reason?: string
}
