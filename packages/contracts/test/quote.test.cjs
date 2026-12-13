/**
 * Contract tests for the Phase 4 quote intake envelope (PLAN.md §11 D-40).
 *
 * The point of these is the *wiring*, not the arithmetic: D-40 lowered intake
 * from 100 MiB to 25 MiB and 750,000 triangles, and a later edit that hardcodes
 * a byte count back into either schema would silently restore the old envelope.
 * So the bounds are asserted against the exported constants, not against
 * literals.
 *
 * Run against the built output (`pnpm --filter @forma/contracts test` builds
 * first) so the package is exercised exactly as consumers consume it.
 */
const assert = require("node:assert/strict")
const { test, describe } = require("node:test")

const {
  QUOTE_INTAKE_MAX_BYTES,
  QUOTE_MAX_TRIANGLES,
  QUOTE_STATUSES,
  QUOTE_MESH_EXTENSIONS,
  QUOTE_MODEL_CONTENT_TYPES,
  QUOTE_MODEL_CONTENT_TYPE_BY_EXTENSION,
  canonicalModelContentType,
  CreateQuoteInputSchema,
  CreateUploadIntentSchema,
  UploadIntentSchema,
  AcceptQuoteSchema,
  QuotePriceSnapshotSchema,
  QuoteCapabilitiesSchema,
  resolveQuoteOptions,
  QUOTE_ASSET_STATES,
  QuoteAssetDtoSchema,
  QuoteAnalysisDtoSchema,
  QuoteDtoSchema,
  QuoteSummaryDtoSchema,
  AdminQuoteAssetDtoSchema,
  AdminQuoteDtoSchema,
  AdminQuoteSummaryDtoSchema,
  FinalizeQuoteUploadSchema,
  QuoteAnalysisFailureSchema,
  QUOTE_ANALYSIS_FAILURE_CODES,
  QUOTE_FAILURE_SIGNATURE_PREFIX,
  QuoteAnalysisJobSchema,
  QUOTE_RESULT_SIGNATURE_PREFIX,
  QUOTE_RESULT_BODY_LIMIT,
} = require("../dist/quote.js")
const { MEDIA_RESULT_SIGNATURE_PREFIX } = require("../dist/commission.js")

const intent = (byteSize) => ({
  extension: "stl",
  byte_size: byteSize,
})

describe("intake envelope constants (D-40)", () => {
  test("25 MiB and 750k triangles", () => {
    assert.equal(QUOTE_INTAKE_MAX_BYTES, 25 * 1024 * 1024)
    assert.equal(QUOTE_INTAKE_MAX_BYTES, 26_214_400)
    assert.equal(QUOTE_MAX_TRIANGLES, 750_000)
  })

  test("the twelve statuses are unchanged by the intake decision", () => {
    assert.equal(QUOTE_STATUSES.length, 12)
    assert.deepEqual([...QUOTE_STATUSES].slice(0, 3), [
      "draft",
      "upload_pending",
      "quarantined",
    ])
  })
})

describe("CreateUploadIntentSchema", () => {
  test("accepts a file exactly at the cap", () => {
    const parsed = CreateUploadIntentSchema.parse(intent(QUOTE_INTAKE_MAX_BYTES))
    assert.equal(parsed.byte_size, QUOTE_INTAKE_MAX_BYTES)
  })

  test("refuses one byte over the cap", () => {
    const result = CreateUploadIntentSchema.safeParse(
      intent(QUOTE_INTAKE_MAX_BYTES + 1),
    )
    assert.equal(result.success, false)
  })

  test("refuses a 250 MiB file — the size class that goes to a human", () => {
    assert.equal(CreateUploadIntentSchema.safeParse(intent(250 * 1024 * 1024)).success, false)
  })

  test("refuses zero, negatives and non-integers", () => {
    for (const size of [0, -1, 1024.5]) {
      assert.equal(CreateUploadIntentSchema.safeParse(intent(size)).success, false)
    }
  })

  test("refuses a format outside stl/obj/3mf", () => {
    assert.equal(
      CreateUploadIntentSchema.safeParse({ extension: "step", byte_size: 1024 }).success,
      false,
    )
  })
})

describe("UploadIntentSchema", () => {
  const valid = {
    asset_id: "asset_01",
    upload_url: "https://s3.example.com/put",
    upload_token: "a".repeat(43),
    required_headers: {
      "content-type": "model/stl",
      "if-none-match": "*",
      "x-amz-meta-intent": "intent_01",
    },
    max_bytes: QUOTE_INTAKE_MAX_BYTES,
    expires_at: "2026-12-02T12:00:00.000Z",
  }

  test("binds max_bytes to the intake constant", () => {
    assert.equal(UploadIntentSchema.safeParse(valid).success, true)
    assert.equal(
      UploadIntentSchema.safeParse({ ...valid, max_bytes: QUOTE_INTAKE_MAX_BYTES + 1 }).success,
      false,
    )
  })

  test("allows loopback http for a dev gateway, and only loopback", () => {
    // Same rule as the commission contract (`isAllowedUploadUrl`): a local S3
    // gateway has no certificate, and a deployed workflow refuses non-HTTPS
    // before a browser ever sees the URL.
    assert.equal(
      UploadIntentSchema.safeParse({
        ...valid,
        upload_url: "http://127.0.0.1:7070/forma-staging/v1/key?X-Amz-Signature=abc",
      }).success,
      true,
    )
    assert.equal(
      UploadIntentSchema.safeParse({ ...valid, upload_url: "http://s3.example.com/put" }).success,
      false,
    )
  })
})

describe("CreateQuoteInputSchema stays strict", () => {
  const valid = {
    process_key: "fdm",
    material_key: "pla",
    finish_key: "matte",
    quantity: 2,
  }

  test("accepts the documented shape", () => {
    assert.equal(CreateQuoteInputSchema.safeParse(valid).success, true)
  })

  test("refuses browser-owned fields instead of stripping them", () => {
    for (const extra of [{ status: "sent" }, { total_minor: 1 }, { owner_customer_id: "x" }]) {
      assert.equal(CreateQuoteInputSchema.safeParse({ ...valid, ...extra }).success, false)
    }
  })

  test("refuses a quantity outside 1..100", () => {
    assert.equal(CreateQuoteInputSchema.safeParse({ ...valid, quantity: 0 }).success, false)
    assert.equal(CreateQuoteInputSchema.safeParse({ ...valid, quantity: 101 }).success, false)
  })
})

describe("AcceptQuoteSchema and price snapshot", () => {
  test("acceptance binds to a 64-hex snapshot and positive versions", () => {
    const ok = {
      expected_aggregate_version: 3,
      accepted_spec_revision: 2,
      snapshot_sha256: "b".repeat(64),
    }
    assert.equal(AcceptQuoteSchema.safeParse(ok).success, true)
    assert.equal(AcceptQuoteSchema.safeParse({ ...ok, snapshot_sha256: "b".repeat(63) }).success, false)
    assert.equal(AcceptQuoteSchema.safeParse({ ...ok, accepted_spec_revision: 0 }).success, false)
  })

  test("a price snapshot keeps money in integer minor units", () => {
    const snapshot = {
      schema_version: 1,
      pricing_version: "2026-12-02.1",
      currency_code: "ron",
      quantity: 1,
      volume_cm3: 12.5,
      machine_seconds: 900,
      material_rate_minor_per_cm3: 40,
      machine_rate_minor_per_second: 1,
      unit_minor: 1500,
      total_minor: 1500,
      setup_minor: 200,
      material_minor: 500,
      machine_minor: 900,
      postprocess_minor: 0,
      minimum_minor: 1000,
      margin_bps: 2500,
      rounding: "ceil_each_component_then_total",
    }
    assert.equal(QuotePriceSnapshotSchema.safeParse(snapshot).success, true)
    assert.equal(
      QuotePriceSnapshotSchema.safeParse({ ...snapshot, total_minor: 1500.5 }).success,
      false,
    )
  })
})

/**
 * A capabilities document is data the studio supplies; these keys are test
 * fixture, not a claim about what FORMA sells. The *shape* is what item 2555
 * owns, and item 2573 supplies the first real document.
 */
const capabilities = () => ({
  schema_version: 1,
  capabilities_version: "2026-12-03.1",
  processes: [
    {
      key: "fdm",
      label: "FDM",
      extensions: [...QUOTE_MESH_EXTENSIONS],
      build_envelope_mm: { x_mm: 350, y_mm: 350, z_mm: 400 },
      max_triangles: QUOTE_MAX_TRIANGLES,
      turnaround_business_days: 5,
      infill_percent: { min: 10, max: 100 },
      layer_height_mm: { min: 0.1, max: 0.6 },
      materials: [
        {
          key: "pla",
          label: "PLA",
          finishes: [
            { key: "matte", label: "Matte" },
            { key: "satin", label: "Satin" },
          ],
        },
        {
          key: "petg",
          label: "PETG",
          finishes: [{ key: "matte", label: "Matte" }],
        },
      ],
    },
    {
      key: "sla",
      label: "SLA",
      extensions: ["stl", "obj"],
      build_envelope_mm: { x_mm: 145, y_mm: 145, z_mm: 185 },
      max_triangles: 500_000,
      turnaround_business_days: 4,
      infill_percent: null,
      layer_height_mm: { min: 0.025, max: 0.15 },
      materials: [
        {
          key: "resin",
          label: "Resin",
          finishes: [{ key: "gloss", label: "Gloss" }],
        },
      ],
    },
  ],
})

const select = (overrides = {}) => ({
  process_key: "fdm",
  material_key: "pla",
  finish_key: "matte",
  ...overrides,
})

describe("QuoteCapabilitiesSchema", () => {
  test("accepts the documented document", () => {
    assert.equal(QuoteCapabilitiesSchema.safeParse(capabilities()).success, true)
  })

  test("a process cannot raise the intake cap it inherits from D-40", () => {
    const doc = capabilities()
    doc.processes[0].max_triangles = QUOTE_MAX_TRIANGLES + 1
    assert.equal(QuoteCapabilitiesSchema.safeParse(doc).success, false)
  })

  test("refuses a duplicate process, material or finish key", () => {
    const dupProcess = capabilities()
    dupProcess.processes.push({ ...dupProcess.processes[0] })
    assert.equal(QuoteCapabilitiesSchema.safeParse(dupProcess).success, false)

    const dupMaterial = capabilities()
    dupMaterial.processes[0].materials.push({ ...dupMaterial.processes[0].materials[0] })
    assert.equal(QuoteCapabilitiesSchema.safeParse(dupMaterial).success, false)

    const dupFinish = capabilities()
    dupFinish.processes[0].materials[0].finishes.push({
      ...dupFinish.processes[0].materials[0].finishes[0],
    })
    assert.equal(QuoteCapabilitiesSchema.safeParse(dupFinish).success, false)
  })

  test("refuses an inverted or empty range and a non-positive envelope", () => {
    const inverted = capabilities()
    inverted.processes[0].infill_percent = { min: 90, max: 10 }
    assert.equal(QuoteCapabilitiesSchema.safeParse(inverted).success, false)

    const flat = capabilities()
    flat.processes[0].layer_height_mm = { min: 0.2, max: 0.2 }
    assert.equal(QuoteCapabilitiesSchema.safeParse(flat).success, false)

    const zeroAxis = capabilities()
    zeroAxis.processes[0].build_envelope_mm.z_mm = 0
    assert.equal(QuoteCapabilitiesSchema.safeParse(zeroAxis).success, false)
  })

  test("refuses a document with no process at all", () => {
    assert.equal(
      QuoteCapabilitiesSchema.safeParse({ ...capabilities(), processes: [] }).success,
      false,
    )
  })
})

describe("resolveQuoteOptions", () => {
  const caps = QuoteCapabilitiesSchema.parse(capabilities())

  test("resolves a valid triple and hands back the capability entries", () => {
    const resolved = resolveQuoteOptions(select({ material_key: "petg" }), caps)
    assert.equal(resolved.ok, true)
    assert.equal(resolved.process.key, "fdm")
    assert.equal(resolved.material.key, "petg")
    assert.equal(resolved.finish.key, "matte")
  })

  test("refuses each unknown slot with its own code", () => {
    assert.deepEqual(resolveQuoteOptions(select({ process_key: "sls" }), caps), {
      ok: false,
      code: "UNKNOWN_PROCESS",
    })
    assert.deepEqual(resolveQuoteOptions(select({ material_key: "resin" }), caps), {
      ok: false,
      code: "UNKNOWN_MATERIAL",
    })
    assert.deepEqual(resolveQuoteOptions(select({ finish_key: "gloss" }), caps), {
      ok: false,
      code: "UNKNOWN_FINISH",
    })
  })

  test("a finish is only valid on the material that offers it", () => {
    // `satin` exists on a sibling material, so this is the cross-product hole.
    assert.deepEqual(resolveQuoteOptions(select({ material_key: "petg", finish_key: "satin" }), caps), {
      ok: false,
      code: "UNKNOWN_FINISH",
    })
  })

  test("accepts range boundaries and refuses just outside them", () => {
    assert.equal(resolveQuoteOptions(select({ infill_percent: 10 }), caps).ok, true)
    assert.equal(resolveQuoteOptions(select({ infill_percent: 100 }), caps).ok, true)
    assert.deepEqual(resolveQuoteOptions(select({ infill_percent: 9 }), caps), {
      ok: false,
      code: "INFILL_OUT_OF_RANGE",
    })
    assert.equal(resolveQuoteOptions(select({ layer_height_mm: 0.1 }), caps).ok, true)
    assert.equal(resolveQuoteOptions(select({ layer_height_mm: 0.6 }), caps).ok, true)
    assert.deepEqual(resolveQuoteOptions(select({ layer_height_mm: 0.65 }), caps), {
      ok: false,
      code: "LAYER_HEIGHT_OUT_OF_RANGE",
    })
  })

  test("a knob the process does not expose is not silently ignored", () => {
    const sla = select({ process_key: "sla", material_key: "resin", finish_key: "gloss", infill_percent: 20 })
    assert.deepEqual(resolveQuoteOptions(sla, caps), {
      ok: false,
      code: "INFILL_NOT_SUPPORTED",
    })
    assert.equal(resolveQuoteOptions({ ...select(), material_key: "resin" }, caps).ok, false)
  })

  test("absent optional knobs are fine", () => {
    assert.equal(resolveQuoteOptions(select(), caps).ok, true)
  })
})

describe("canonical content type", () => {
  test("one entry per extension, and the map drives the DTO enum", () => {
    assert.deepEqual(Object.keys(QUOTE_MODEL_CONTENT_TYPE_BY_EXTENSION), [...QUOTE_MESH_EXTENSIONS])
    assert.deepEqual(
      Object.values(QUOTE_MODEL_CONTENT_TYPE_BY_EXTENSION),
      [...QUOTE_MODEL_CONTENT_TYPES],
    )
    for (const extension of QUOTE_MESH_EXTENSIONS) {
      assert.equal(canonicalModelContentType(extension), QUOTE_MODEL_CONTENT_TYPE_BY_EXTENSION[extension])
    }
  })
})

const snapshot = (overrides = {}) => ({
  schema_version: 1,
  pricing_version: "2026-12-03.1",
  currency_code: "ron",
  quantity: 1,
  volume_cm3: 12.5,
  machine_seconds: 900,
  material_rate_minor_per_cm3: 40,
  machine_rate_minor_per_second: 1,
  unit_minor: 1500,
  total_minor: 1500,
  setup_minor: 200,
  material_minor: 500,
  machine_minor: 900,
  postprocess_minor: 0,
  minimum_minor: 1000,
  margin_bps: 2500,
  rounding: "ceil_each_component_then_total",
  ...overrides,
})

const asset = () => ({
  id: "quoteasset_01",
  public_asset_id: "0f7f1d34-8c5b-4c3b-9a4e-0d1f2a3b4c5d",
  display_filename: "forma-bust.stl",
  extension: "stl",
  content_type: "model/stl",
  state: "accepted",
  virus_scan_state: "clean",
  byte_size: 8_388_608,
  spec_revision: 2,
  finalized_at: "2026-12-03T10:00:00.000Z",
  created_at: "2026-12-03T09:55:00.000Z",
})

const event = () => ({
  id: "quoteevent_01",
  event_type: "quote_estimated",
  from_status: "processing",
  to_status: "estimated",
  actor_type: "system",
  public_message: null,
  aggregate_version: 3,
  spec_revision: 2,
  created_at: "2026-12-03T10:05:00.000Z",
})

const analysis = () => ({
  result: "valid",
  parser_version: "1.0.0",
  spec_revision: 2,
  unit: "mm",
  bounds_mm: { x: 120.5, y: 80, z: 240 },
  volume_mm3: 1_250_000,
  vertex_count: 64_000,
  triangle_count: 128_000,
  component_count: 1,
  watertight: true,
  manifold: true,
  reasons: [],
})

const quote = (overrides = {}) => ({
  id: "quote_01",
  status: "estimated",
  process_key: "fdm",
  material_key: "pla",
  finish_key: "matte",
  quantity: 2,
  infill_percent: 20,
  layer_height_mm: 0.2,
  customer_notes: "A small bust of my grandfather.",
  aggregate_version: 3,
  spec_revision: 2,
  pricing: snapshot({ quantity: 2, unit_minor: 1500, total_minor: 3000 }),
  pricing_snapshot_sha256: "c".repeat(64),
  analysis: analysis(),
  assets: [asset()],
  events: [event()],
  expires_at: "2026-12-17T10:00:00.000Z",
  accepted_at: null,
  created_at: "2026-12-03T09:55:00.000Z",
  updated_at: "2026-12-03T10:05:00.000Z",
  ...overrides,
})

describe("QuoteDtoSchema", () => {
  test("parses the documented projection, with and without a price", () => {
    assert.equal(QuoteDtoSchema.safeParse(quote()).success, true)
    assert.equal(
      QuoteDtoSchema.safeParse(quote({ pricing: null, pricing_snapshot_sha256: null })).success,
      true,
    )
  })

  test("a price the customer cannot prove is refused", () => {
    assert.equal(QuoteDtoSchema.safeParse(quote({ pricing_snapshot_sha256: null })).success, false)
    assert.equal(QuoteDtoSchema.safeParse(quote({ pricing: null })).success, false)
  })

  test("never carries a private storage fact or the owner id", () => {
    for (const extra of [
      { object_key: "v1/quotes/cus_1/…/abc.stl" },
      { staging_key: "v1/quotes/cus_1/…/abc.stl" },
      { quarantine_key: "v1/quotes/cus_1/…/abc.stl" },
      { preview_key: "v1/quotes/cus_1/…/abc.webp" },
      { owner_customer_id: "cus_1" },
      { input_sha256: "d".repeat(64) },
      { parse_attempt_count: 1 },
    ]) {
      assert.equal(QuoteDtoSchema.safeParse(quote(extra)).success, false, Object.keys(extra)[0])
    }
  })

  test("the DTO's own values satisfy AcceptQuoteSchema", () => {
    // The wiring that matters: the storefront builds the accept call from the
    // DTO it rendered, so a renamed digest field would break acceptance.
    const dto = QuoteDtoSchema.parse(quote())
    const accepted = AcceptQuoteSchema.safeParse({
      expected_aggregate_version: dto.aggregate_version,
      accepted_spec_revision: dto.spec_revision,
      snapshot_sha256: dto.pricing_snapshot_sha256,
    })
    assert.equal(accepted.success, true)
  })

  test("the analysis projection refuses geometry that a rejection cannot have", () => {
    assert.equal(QuoteAnalysisDtoSchema.safeParse(analysis()).success, true)
    assert.equal(
      QuoteAnalysisDtoSchema.safeParse({ ...analysis(), result: "review_required" }).success,
      true,
    )
    const rejected = {
      result: "rejected",
      parser_version: "1.0.0",
      spec_revision: 2,
      reason: "E_GEOMETRY",
    }
    assert.equal(QuoteAnalysisDtoSchema.safeParse(rejected).success, true)
    assert.equal(
      QuoteAnalysisDtoSchema.safeParse({ ...rejected, bounds_mm: { x: 1, y: 1, z: 1 } }).success,
      false,
    )
    assert.equal(
      QuoteAnalysisDtoSchema.safeParse({ ...rejected, reason: "non_manifold" }).success,
      false,
    )
  })

  test("every lifecycle state the DML allows is projectable", () => {
    for (const state of QUOTE_ASSET_STATES) {
      assert.equal(QuoteAssetDtoSchema.safeParse({ ...asset(), state }).success, true, state)
    }
  })

  test("the asset projection refuses counts the customer must not see", () => {
    assert.equal(QuoteAssetDtoSchema.safeParse(asset()).success, true)
    assert.equal(
      QuoteAssetDtoSchema.safeParse({ ...asset(), analysis_job_id: null }).success,
      false,
    )
    assert.equal(
      QuoteAssetDtoSchema.safeParse({ ...asset(), content_type: "application/octet-stream" }).success,
      false,
    )
  })
})

describe("QuoteSummaryDtoSchema", () => {
  test("is the list row: no children travel with it", () => {
    const row = {
      id: "quote_01",
      status: "estimated",
      process_key: "fdm",
      material_key: "pla",
      finish_key: "matte",
      quantity: 2,
      aggregate_version: 3,
      spec_revision: 2,
      pricing: snapshot({ quantity: 2, unit_minor: 1500, total_minor: 3000 }),
      expires_at: "2026-12-17T10:00:00.000Z",
      created_at: "2026-12-03T09:55:00.000Z",
      updated_at: "2026-12-03T10:05:00.000Z",
    }
    assert.equal(QuoteSummaryDtoSchema.safeParse(row).success, true)
    assert.equal(QuoteSummaryDtoSchema.safeParse({ ...row, assets: [asset()] }).success, false)
    assert.equal(
      QuoteSummaryDtoSchema.safeParse({ ...row, analysis: analysis() }).success,
      false,
    )
  })
})

describe("Admin projections", () => {
  test("staff see the owner, the assignment and the retry facts", () => {
    const adminAsset = {
      ...asset(),
      analysis_job_id: "6f1c2a9e-2c4b-4f7a-9d2e-3b5c7d9e1f20",
      finalize_attempt_count: 1,
      parse_attempt_count: 2,
    }
    const adminQuote = {
      ...quote(),
      owner_customer_id: "cus_01",
      assigned_staff_user_id: "user_01",
      assets: [adminAsset],
      events: [{ ...event(), private_note: "scale looked ambiguous" }],
      order_ids: ["order_01"],
      cart_ids: ["cart_01"],
    }
    assert.equal(AdminQuoteAssetDtoSchema.safeParse(adminAsset).success, true)
    assert.equal(AdminQuoteDtoSchema.safeParse(adminQuote).success, true)
    // The staff lens without the private note is not the staff lens.
    assert.equal(
      AdminQuoteDtoSchema.safeParse({ ...adminQuote, events: [event()] }).success,
      false,
    )
    // And the customer lens never accepts it.
    assert.equal(
      QuoteDtoSchema.safeParse({
        ...quote(),
        events: [{ ...event(), private_note: "internal" }],
      }).success,
      false,
    )
  })

  test("even staff never receive an object key", () => {
    const adminAsset = {
      ...asset(),
      analysis_job_id: null,
      finalize_attempt_count: 0,
      parse_attempt_count: 0,
      quarantine_key: "v1/quotes/cus_01/…/abc.stl",
    }
    assert.equal(AdminQuoteAssetDtoSchema.safeParse(adminAsset).success, false)
  })

  test("the customer projection cannot be mistaken for the admin one", () => {
    assert.equal(QuoteDtoSchema.safeParse(quote({ owner_customer_id: "cus_01" })).success, false)

    const adminRow = {
      id: "quote_01",
      status: "estimated",
      owner_customer_id: "cus_01",
      assigned_staff_user_id: null,
      process_key: "fdm",
      material_key: "pla",
      finish_key: "matte",
      quantity: 2,
      aggregate_version: 3,
      spec_revision: 2,
      pricing: snapshot({ quantity: 2, unit_minor: 1500, total_minor: 3000 }),
      expires_at: "2026-12-17T10:00:00.000Z",
      created_at: "2026-12-03T09:55:00.000Z",
      updated_at: "2026-12-03T10:05:00.000Z",
    }
    assert.equal(AdminQuoteSummaryDtoSchema.safeParse(adminRow).success, true)
    assert.equal(
      AdminQuoteSummaryDtoSchema.safeParse({
        ...adminRow,
        assigned_staff_user_id: undefined,
      }).success,
      false,
    )
    assert.equal(
      AdminQuoteSummaryDtoSchema.safeParse({ ...adminRow, customer_notes: "hi" }).success,
      false,
    )
  })
})

describe("FinalizeQuoteUploadSchema and the supervisor report (item 2562)", () => {
  test("bounds the claim by the exported intake constant", () => {
    assert.equal(
      FinalizeQuoteUploadSchema.safeParse({ claimed_byte_size: QUOTE_INTAKE_MAX_BYTES }).success,
      true,
    )
    assert.equal(
      FinalizeQuoteUploadSchema.safeParse({ claimed_byte_size: QUOTE_INTAKE_MAX_BYTES + 1 }).success,
      false,
    )
    assert.equal(FinalizeQuoteUploadSchema.safeParse({ claimed_byte_size: 0 }).success, false)
  })

  test("is strict about what a browser may claim", () => {
    assert.equal(
      FinalizeQuoteUploadSchema.safeParse({ claimed_byte_size: 10, client_sha256_claim: "a".repeat(64) })
        .success,
      true,
    )
    assert.equal(
      FinalizeQuoteUploadSchema.safeParse({ claimed_byte_size: 10, client_sha256_claim: "short" }).success,
      false,
    )
    assert.equal(
      FinalizeQuoteUploadSchema.safeParse({ claimed_byte_size: 10, staging_key: "v1/leak" }).success,
      false,
    )
  })

  test("accepts only the four failure codes and no extra field", () => {
    const report = {
      job_id: "6f1a1c0e-5c3b-4b8f-9a6f-2f6a1b0c9d8e",
      asset_id: "qasset_1",
      spec_revision: 1,
      failure_code: "timeout",
    }
    assert.deepEqual([...QUOTE_ANALYSIS_FAILURE_CODES], [
      "timeout",
      "sandbox_exit",
      "resource_limit",
      "transient_parser_error",
    ])
    assert.equal(QuoteAnalysisFailureSchema.safeParse(report).success, true)
    assert.equal(
      QuoteAnalysisFailureSchema.safeParse({ ...report, failure_code: "stack_trace" }).success,
      false,
    )
    assert.equal(
      QuoteAnalysisFailureSchema.safeParse({ ...report, details: "/tmp/stack" }).success,
      false,
    )
  })

  test("the failure prefix is its own purpose, not the media result prefix", () => {
    assert.equal(QUOTE_FAILURE_SIGNATURE_PREFIX.startsWith("forma-quote-analysis-failure"), true)
    assert.notEqual(QUOTE_FAILURE_SIGNATURE_PREFIX, MEDIA_RESULT_SIGNATURE_PREFIX)
  })
})

describe("the analysis job payload (D-52)", () => {
  const fixture = require("./fixtures/quote-analysis-job.json")

  test("the shared fixture is a valid job", () => {
    const parsed = QuoteAnalysisJobSchema.safeParse(fixture)
    assert.equal(parsed.success, true, parsed.success ? "" : JSON.stringify(parsed.error.issues))
  })

  test("a job without an object key is refused, because the supervisor cannot derive it", () => {
    const { object_key: _omitted, ...withoutKey } = fixture
    assert.equal(QuoteAnalysisJobSchema.safeParse(withoutKey).success, false)
  })

  test("a key outside the private object pattern is refused before the worker reads it", () => {
    for (const object_key of [
      "v1/commissions/quo_x/3f8a1e9c-4b7d-4e2a-9c1b-0d6e5f4a3b2c/AAAAAAAAAAAAAAAAAAAAAA.stl",
      "v1/quotes/quo_x/../secrets/AAAAAAAAAAAAAAAAAAAAAA.stl",
      "https://bucket.example/v1/quotes/quo_x/a/b.stl",
      "v1/quotes/quo_x/3f8a1e9c-4b7d-4e2a-9c1b-0d6e5f4a3b2c/AAAAAAAAAAAAAAAAAAAAAA.exe",
      // A mesh job may not name a photograph: the worker refuses it, so the
      // producer must too or the attempt is spent on a job nobody can run.
      `v1/quotes/${fixture.quote_id}/3f8a1e9c-4b7d-4e2a-9c1b-0d6e5f4a3b2c/AAAAAAAAAAAAAAAAAAAAAA.png`,
      // …and it may not name another quote's container.
      `v1/quotes/quo_other${fixture.quote_id}/3f8a1e9c-4b7d-4e2a-9c1b-0d6e5f4a3b2c/AAAAAAAAAAAAAAAAAAAAAA.stl`,
    ]) {
      assert.equal(
        QuoteAnalysisJobSchema.safeParse({ ...fixture, object_key }).success,
        false,
        object_key,
      )
    }
  })

  test("the payload is strict: a size claim or a filename cannot ride along", () => {
    for (const extra of [{ byte_size: 134 }, { filename: "model.stl" }, { owner_id: "cus_1" }]) {
      assert.equal(QuoteAnalysisJobSchema.safeParse({ ...fixture, ...extra }).success, false)
    }
  })

  test("the ids use the worker's own shapes, so a producer bug cannot enqueue a job it will drop", () => {
    assert.equal(QuoteAnalysisJobSchema.safeParse({ ...fixture, quote_id: "quo-1" }).success, false)
    assert.equal(QuoteAnalysisJobSchema.safeParse({ ...fixture, asset_id: "qasset-1" }).success, false)
    assert.equal(QuoteAnalysisJobSchema.safeParse({ ...fixture, quote_id: "q".repeat(65) }).success, false)
  })

  test("the result transport has its own purpose prefix and body cap", () => {
    assert.equal(QUOTE_RESULT_SIGNATURE_PREFIX.startsWith("forma-quote-analysis-result"), true)
    assert.notEqual(QUOTE_RESULT_SIGNATURE_PREFIX, QUOTE_FAILURE_SIGNATURE_PREFIX)
    assert.notEqual(QUOTE_RESULT_SIGNATURE_PREFIX, MEDIA_RESULT_SIGNATURE_PREFIX)
    assert.equal(QUOTE_RESULT_BODY_LIMIT, "64kb")
  })
})
