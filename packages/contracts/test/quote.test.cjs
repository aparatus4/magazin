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
  CreateQuoteInputSchema,
  CreateUploadIntentSchema,
  UploadIntentSchema,
  AcceptQuoteSchema,
  QuotePriceSnapshotSchema,
} = require("../dist/quote.js")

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

  test("still refuses a plain-http upload URL", () => {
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
