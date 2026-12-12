import type { CommissionStatus, StaffRole } from "@forma/contracts/commission"
import type { QuoteStatus } from "@forma/contracts/quote"
import type { ReviewStatus } from "@forma/contracts/review"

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

/* ------------------------------------------------------------------------- *
 * Quotes (§9.7 item 2577)
 *
 * The same rule as the commission shapes above: the server validates every
 * response with `AdminQuoteDtoSchema.parse`, so these are a restatement of that
 * contract for the browser bundle, not a second source of truth.
 * ------------------------------------------------------------------------- */

export type QuotePriceSnapshot = {
  schema_version: 1
  pricing_version: string
  currency_code: string
  quantity: number
  volume_cm3: number
  machine_seconds: number
  material_rate_minor_per_cm3: number
  machine_rate_minor_per_second: number
  unit_minor: number
  total_minor: number
  setup_minor: number
  material_minor: number
  machine_minor: number
  postprocess_minor: number
  minimum_minor: number
  margin_bps: number
  rounding: "ceil_each_component_then_total"
}

export type QuoteAssetState =
  | "intent"
  | "uploaded"
  | "quarantined"
  | "processing"
  | "retryable_error"
  | "accepted"
  | "rejected"
  | "deleted"
  | "expired"
  | "abandoned"

export type QuoteAsset = {
  id: string
  public_asset_id: string
  display_filename: string
  extension: "stl" | "obj" | "3mf"
  content_type: string
  state: QuoteAssetState
  virus_scan_state: "pending" | "clean" | "infected" | "error"
  byte_size: number | null
  spec_revision: number
  analysis_job_id: string | null
  finalize_attempt_count: number
  parse_attempt_count: number
  finalized_at: string | null
  created_at: string
}

export type QuoteMeshFacts = {
  parser_version: string
  spec_revision: number
  unit: "mm" | "inch" | "unknown"
  bounds_mm: { x: number; y: number; z: number }
  volume_mm3: number
  vertex_count: number
  triangle_count: number
  component_count: number
  watertight: boolean
  manifold: boolean
  reasons: string[]
}

export type QuoteAnalysis =
  | ({ result: "valid" | "review_required" } & QuoteMeshFacts)
  | { result: "rejected"; parser_version: string; spec_revision: number; reason: string }

export type QuoteEvent = {
  id: string
  event_type: string
  from_status: QuoteStatus | null
  to_status: QuoteStatus | null
  actor_type: "customer" | "user" | "system" | "worker"
  public_message: string | null
  private_note: string | null
  aggregate_version: number
  spec_revision: number
  created_at: string
}

export type QuoteSummary = {
  id: string
  status: QuoteStatus
  owner_customer_id: string
  assigned_staff_user_id: string | null
  process_key: string
  material_key: string
  finish_key: string
  quantity: number
  aggregate_version: number
  spec_revision: number
  pricing: QuotePriceSnapshot | null
  expires_at: string | null
  created_at: string
  updated_at: string
}

export type QuoteDetail = QuoteSummary & {
  infill_percent: number | null
  layer_height_mm: number | null
  customer_notes: string | null
  pricing_snapshot_sha256: string | null
  analysis: QuoteAnalysis | null
  assets: QuoteAsset[]
  events: QuoteEvent[]
  order_ids: string[]
  cart_ids: string[]
  accepted_at: string | null
}

export type QuoteListResponse = {
  quotes: QuoteSummary[]
  count: number
  limit: number
  offset: number
}

export type QuoteDetailResponse = { quote: QuoteDetail }

/** One row of the review moderation queue (§9.8 item 6). */
export type AdminReviewPhoto = {
  id: string
  url: string
  width: number
  height: number
}

export type AdminReview = {
  id: string
  order_id: string
  line_item_id: string
  product_id: string | null
  customer_id: string
  rating: number
  title: string | null
  body: string
  status: ReviewStatus
  verified: boolean
  created_at: string | null
  published_at: string | null
  moderated_by: string | null
  moderation_reason: string | null
  moderated_at: string | null
  photos: AdminReviewPhoto[]
}

export type ReviewListResponse = {
  reviews: AdminReview[]
  count: number
  limit: number
  offset: number
}

export type ReviewModerationResponse = { review: AdminReview }
