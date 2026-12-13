import { toQuoteAnalysisDto, toQuoteAssetDto, toQuoteDto, toQuoteSummary } from "../dto"
import type {
  QuoteAnalysisRow,
  QuoteAssetRow,
  QuoteEventRow,
  QuoteRow,
} from "../../../modules/quotes/service"

/**
 * The customer projection is the last line before bytes reach the storefront.
 * What it must never do is emit a storage key, a server-only field or an
 * invented shape; what it must do is satisfy the shared DTO the storefront and
 * the contract tests already parse.
 */

const AT = new Date("2026-12-03T09:00:00.000Z")

const row = (overrides: Partial<QuoteRow> = {}): QuoteRow => ({
  id: "quo_01",
  owner_customer_id: "cus_owner",
  status: "draft",
  process_key: "fdm",
  material_key: "pla",
  finish_key: "matte",
  quantity: 1,
  infill_percent: null,
  layer_height_mm: null,
  customer_notes: "a private note",
  aggregate_version: 1,
  spec_revision: 1,
  currency_code: "ron",
  total_minor: null,
  pricing_version: null,
  pricing_snapshot: null,
  snapshot_sha256: null,
  assigned_staff_user_id: null,
  idempotency_key: "a".repeat(24),
  expires_at: null,
  accepted_at: null,
  converted_at: null,
  created_at: AT,
  updated_at: AT,
  ...overrides,
})

const PRICING = {
  schema_version: 1 as const,
  pricing_version: "rules-v1",
  currency_code: "ron",
  quantity: 1,
  volume_cm3: 12.5,
  machine_seconds: 3600,
  material_rate_minor_per_cm3: 200,
  machine_rate_minor_per_second: 1,
  unit_minor: 42_000,
  total_minor: 42_000,
  setup_minor: 5_000,
  material_minor: 2_500,
  machine_minor: 3_600,
  postprocess_minor: 0,
  minimum_minor: 5_000,
  margin_bps: 10_000,
  rounding: "ceil_each_component_then_total" as const,
}

const assetRow = (overrides: Partial<QuoteAssetRow> = {}): QuoteAssetRow => ({
  id: "qasset_01",
  quote_id: "quo_01",
  public_asset_id: "0f3b8c1e-5a64-4b8e-9a51-6f0f0d5f1a2b",
  role: "model",
  spec_revision: 1,
  original_filename: "bust.stl",
  extension: "stl",
  declared_content_type: "model/stl",
  staging_key: "v1/quotes/quo_01/staging/secret.stl",
  quarantine_key: "v1/quotes/quo_01/quarantine/secret.stl",
  claimed_byte_size: 1024,
  byte_size: 1024,
  client_sha256_claim: null,
  sha256: "c".repeat(64),
  state: "quarantined",
  intent_expires_at: AT,
  finalized_at: AT,
  retention_deadline: null,
  sign_count: 1,
  finalize_attempt_count: 1,
  parse_attempt_count: 0,
  analysis_job_id: "6f1a1c0e-5c3b-4b8f-9a6f-2f6a1b0c9d8e",
  virus_scan_state: "pending",
  virus_scanner_version: null,
  virus_scan_completed_at: null,
  created_at: AT,
  ...overrides,
})

const eventRow = (overrides: Partial<QuoteEventRow> = {}): QuoteEventRow => ({
  id: "qevt_01",
  quote_id: "quo_01",
  event_type: "quote_created",
  actor_type: "customer",
  actor_id: "cus_owner",
  from_status: null,
  to_status: "draft",
  public_message: null,
  private_note: null,
  aggregate_version: 1,
  spec_revision: 1,
  occurred_at: AT,
  created_at: AT,
  ...overrides,
})

const analysisRow = (overrides: Partial<QuoteAnalysisRow> = {}): QuoteAnalysisRow => ({
  id: "qan_01",
  job_id: "6f1a1c0e-5c3b-4b8f-9a6f-2f6a1b0c9d8e",
  input_sha256: "c".repeat(64),
  spec_revision: 1,
  schema_version: 1,
  parser_version: "1.0.0",
  analysis_state: "review_required",
  unit: "mm",
  bounds_x_mm: 30,
  bounds_y_mm: 40,
  bounds_z_mm: 50,
  volume_mm3: 12_500,
  vertex_count: 100,
  triangle_count: 200,
  component_count: 1,
  watertight: true,
  manifold: true,
  review_reasons: null,
  rejection_reason: null,
  completed_at: AT,
  created_at: AT,
  ...overrides,
})

describe("toQuoteAssetDto", () => {
  it("projects display fields and no storage key", () => {
    const dto = toQuoteAssetDto(assetRow())
    expect(dto.display_filename).toBe("bust.stl")
    expect(dto.content_type).toBe("model/stl")
    const serialised = JSON.stringify(dto)
    expect(serialised).not.toContain("staging_key")
    expect(serialised).not.toContain("quarantine_key")
    expect(serialised).not.toContain(String(assetRow().sha256))
  })

  it("refuses a non-canonical content type instead of inventing one", () => {
    expect(() =>
      toQuoteAssetDto(assetRow({ declared_content_type: "application/octet-stream" })),
    ).toThrow()
  })
})

describe("toQuoteAnalysisDto", () => {
  it("projects no reasons for a clean result", () => {
    const dto = toQuoteAnalysisDto(analysisRow())
    expect(dto).toMatchObject({ result: "review_required", reasons: [], unit: "mm" })
  })

  it("projects the persisted review reasons in contract order", () => {
    const dto = toQuoteAnalysisDto(
      analysisRow({ review_reasons: ["multi_shell", "unknown_unit"] }),
    )
    expect(dto).toMatchObject({
      result: "review_required",
      reasons: ["unknown_unit", "multi_shell"],
    })
  })

  it("drops a reason the contract does not name, keeping the analysis", () => {
    const dto = toQuoteAnalysisDto(
      analysisRow({ review_reasons: ["open_shell", "made_up_reason" as never] }),
    )
    expect(dto).toMatchObject({ result: "review_required", reasons: ["open_shell"] })
  })

  it("projects a rejection as its code alone", () => {
    const dto = toQuoteAnalysisDto(
      analysisRow({
        analysis_state: "rejected",
        rejection_reason: "E_BOMB",
        unit: null,
        bounds_x_mm: null,
        bounds_y_mm: null,
        bounds_z_mm: null,
        volume_mm3: null,
        vertex_count: null,
        triangle_count: null,
        component_count: null,
        watertight: null,
        manifold: null,
      }),
    )
    expect(dto).toEqual({ parser_version: "1.0.0", spec_revision: 1, result: "rejected", reason: "E_BOMB" })
    expect(JSON.stringify(dto)).not.toContain("bounds")
  })

  it("projects null when a geometry fact the contract requires is missing", () => {
    expect(toQuoteAnalysisDto(analysisRow({ watertight: null }))).toBeNull()
    expect(toQuoteAnalysisDto(analysisRow({ analysis_state: "rejected", rejection_reason: null }))).toBeNull()
    expect(toQuoteAnalysisDto(null)).toBeNull()
  })
})

describe("toQuoteDto", () => {
  it("projects a draft with no price and no analysis", () => {
    const dto = toQuoteDto(row(), [], [], null)
    expect(dto.status).toBe("draft")
    expect(dto.pricing).toBeNull()
    expect(dto.pricing_snapshot_sha256).toBeNull()
    expect(dto.analysis).toBeNull()
    expect(dto.customer_notes).toBe("a private note")
  })

  it("never emits the owner, the idempotency key or a job id", () => {
    const serialised = JSON.stringify(toQuoteDto(row(), [assetRow()], [eventRow()], analysisRow()))
    expect(serialised).not.toContain("cus_owner")
    expect(serialised).not.toContain(row().idempotency_key as string)
    expect(serialised).not.toContain("analysis_job_id")
    expect(serialised).not.toContain("assigned_staff_user_id")
    expect(serialised).not.toContain("v1/quotes/")
  })

  it("carries the price snapshot and its digest together", () => {
    const dto = toQuoteDto(
      row({ status: "sent", total_minor: 42_000, pricing_snapshot: PRICING, snapshot_sha256: "d".repeat(64) }),
      [],
      [],
      null,
    )
    expect(dto.pricing?.total_minor).toBe(42_000)
    expect(dto.pricing_snapshot_sha256).toBe("d".repeat(64))
  })

  it("refuses a price the customer could not accept", () => {
    expect(() =>
      toQuoteDto(row({ pricing_snapshot: PRICING, snapshot_sha256: null }), [], [], null),
    ).toThrow()
  })

  it("includes the event trail and the latest analysis", () => {
    const dto = toQuoteDto(row(), [assetRow()], [eventRow()], analysisRow())
    expect(dto.assets).toHaveLength(1)
    expect(dto.events[0]?.from_status).toBeNull()
    expect(dto.analysis?.result).toBe("review_required")
  })
})

describe("toQuoteSummary", () => {
  it("carries no children", () => {
    const summary = toQuoteSummary(row())
    expect(summary).not.toHaveProperty("assets")
    expect(summary).not.toHaveProperty("events")
    expect(summary).not.toHaveProperty("analysis")
  })
})
