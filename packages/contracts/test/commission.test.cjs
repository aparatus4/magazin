/**
 * Contract tests for the commission module.
 *
 * Run against the built output (`pnpm --filter @forma/contracts test` builds
 * first) so the package is exercised exactly as consumers consume it.
 */
const assert = require("node:assert/strict")
const { createHash } = require("node:crypto")
const { test, describe } = require("node:test")

const { readFileSync } = require("node:fs")
const { join } = require("node:path")

const {
  COMMISSION_STATUSES,
  COMMISSION_TERMINAL_STATUSES,
  COMMISSION_TRANSITIONS,
  COMMISSION_TRANSITION_EDGES,
  isCommissionTransitionAllowed,
  CommissionStatusTransitionSchema,
  CommissionPriceSnapshotSchema,
  CommissionChargeSnapshotSchema,
  CreateCommissionInputSchema,
  CreateCommissionUploadIntentSchema,
  CommissionUploadIntentSchema,
  isAllowedUploadUrl,
  FinalizeUploadInputSchema,
  ApproveProofSchema,
  RequestProofChangesSchema,
  CommissionDtoSchema,
  MediaQueueJobSchema,
  PRIVATE_OBJECT_KEY_PATTERN,
  canonicalJson,
  MAX_SOURCE_BYTE_SIZE,
  MEDIA_RESULT_SCHEMA_VERSION,
  MediaResultSchema,
  MEDIA_REJECTION_REASONS,
} = require("../dist/commission.js")

/**
 * One fixture, two schemas: the worker validates the same document from its own
 * package (`apps/private-media-worker/src/result.ts`) because its image ships
 * without the workspace packages. Both suites read this file, so an edit to one
 * half that the other cannot accept fails a test instead of a live upload.
 */
const mediaResultFixture = JSON.parse(
  readFileSync(join(__dirname, "fixtures", "media-result.json"), "utf8")
)

describe("state machine", () => {
  test("declares the exact status tuple", () => {
    assert.deepEqual(COMMISSION_STATUSES, [
      "brief_received",
      "review",
      "quote_sent",
      "deposit_pending",
      "sculpting",
      "proof_sent",
      "changes_requested",
      "approved",
      "printing",
      "finishing",
      "balance_pending",
      "shipped",
      "cancelled",
    ])
  })

  test("matches the plan's edge list one-for-one", () => {
    const expected = [
      "brief_received>review",
      "brief_received>cancelled",
      "review>quote_sent",
      "review>cancelled",
      "quote_sent>deposit_pending",
      "quote_sent>review",
      "quote_sent>cancelled",
      "deposit_pending>sculpting",
      "deposit_pending>cancelled",
      "sculpting>proof_sent",
      "sculpting>cancelled",
      "proof_sent>changes_requested",
      "proof_sent>approved",
      "proof_sent>cancelled",
      "changes_requested>sculpting",
      "changes_requested>cancelled",
      "approved>printing",
      "approved>cancelled",
      "printing>finishing",
      "printing>cancelled",
      "finishing>balance_pending",
      "finishing>shipped",
      "finishing>cancelled",
      "balance_pending>shipped",
      "balance_pending>cancelled",
    ]
    assert.deepEqual([...COMMISSION_TRANSITION_EDGES].sort(), expected.sort())
  })

  test("terminal states have no outgoing edge", () => {
    for (const status of COMMISSION_TERMINAL_STATUSES) {
      assert.deepEqual(COMMISSION_TRANSITIONS[status], [])
    }
  })

  test("rejects illegal and unknown transitions", () => {
    assert.equal(isCommissionTransitionAllowed("shipped", "cancelled"), false)
    assert.equal(isCommissionTransitionAllowed("brief_received", "approved"), false)
    assert.equal(isCommissionTransitionAllowed("nonsense", "review"), false)
    assert.equal(isCommissionTransitionAllowed("brief_received", "review"), true)
  })

  test("transition schema fails closed on an illegal edge", () => {
    const bad = CommissionStatusTransitionSchema.safeParse({
      from: "approved",
      to: "sculpting",
    })
    assert.equal(bad.success, false)
    const good = CommissionStatusTransitionSchema.safeParse({
      from: "finishing",
      to: "shipped",
    })
    assert.equal(good.success, true)
  })
})

describe("price snapshot", () => {
  const valid = {
    schema_version: 1,
    pricing_version: "2026-12-a",
    currency_code: "ron",
    total_minor: 42000,
    deposit_minor: 12600,
    balance_minor: 29400,
  }

  test("accepts a split that sums to the total", () => {
    assert.equal(CommissionPriceSnapshotSchema.safeParse(valid).success, true)
  })

  test("rejects deposit plus balance drift", () => {
    const result = CommissionPriceSnapshotSchema.safeParse({
      ...valid,
      balance_minor: valid.balance_minor - 1,
    })
    assert.equal(result.success, false)
  })

  test("rejects fractional minor units and extra fields", () => {
    assert.equal(
      CommissionPriceSnapshotSchema.safeParse({ ...valid, total_minor: 420.5 }).success,
      false
    )
    assert.equal(
      CommissionPriceSnapshotSchema.safeParse({ ...valid, discount_minor: 0 }).success,
      false
    )
  })

  test("rejects a zero total and a non-lowercase currency", () => {
    assert.equal(
      CommissionPriceSnapshotSchema.safeParse({ ...valid, total_minor: 0 }).success,
      false
    )
    assert.equal(
      CommissionPriceSnapshotSchema.safeParse({ ...valid, currency_code: "RON" }).success,
      false
    )
  })
})

describe("charge snapshot", () => {
  const valid = {
    schema_version: 1,
    commission_id: "com_123",
    purpose: "deposit",
    amount_minor: 12600,
    currency_code: "ron",
    pricing_version: "2026-12-a",
    commission_snapshot_sha256: "a".repeat(64),
    commission_aggregate_version_at_creation: 3,
  }

  test("accepts a complete charge snapshot", () => {
    assert.equal(CommissionChargeSnapshotSchema.safeParse(valid).success, true)
  })

  test("rejects a short or non-hex digest", () => {
    assert.equal(
      CommissionChargeSnapshotSchema.safeParse({ ...valid, commission_snapshot_sha256: "abc" }).success,
      false
    )
    assert.equal(
      CommissionChargeSnapshotSchema.safeParse({ ...valid, commission_snapshot_sha256: "z".repeat(64) }).success,
      false
    )
  })

  test("rejects an unknown purpose", () => {
    assert.equal(
      CommissionChargeSnapshotSchema.safeParse({ ...valid, purpose: "refund" }).success,
      false
    )
  })
})

describe("create brief input", () => {
  const valid = {
    subject_type: "person",
    style_key: "classical",
    size_key: "24cm",
    finish_key: "sandstone",
    source_photo_consent: { accepted: true, consent_version: "v1" },
  }

  test("accepts the documented shape", () => {
    assert.equal(CreateCommissionInputSchema.safeParse(valid).success, true)
  })

  test("rejects server-owned fields from the browser", () => {
    for (const injected of [
      { customer_id: "cus_1" },
      { status: "approved" },
      { total_minor: 1 },
      { deposit_minor: 1 },
      { owner_customer_id: "cus_1" },
      { object_key: "v1/x" },
      { aggregate_version: 9 },
    ]) {
      assert.equal(
        CreateCommissionInputSchema.safeParse({ ...valid, ...injected }).success,
        false,
        `expected ${Object.keys(injected)[0]} to be rejected`
      )
    }
  })

  test("requires accepted processing consent", () => {
    assert.equal(
      CreateCommissionInputSchema.safeParse({
        ...valid,
        source_photo_consent: { accepted: false, consent_version: "v1" },
      }).success,
      false
    )
  })

  test("bounds the gift note at 500 characters", () => {
    assert.equal(
      CreateCommissionInputSchema.safeParse({ ...valid, gift_note: "x".repeat(501) }).success,
      false
    )
    assert.equal(
      CreateCommissionInputSchema.safeParse({ ...valid, gift_note: "x".repeat(500) }).success,
      true
    )
  })
})

describe("upload inputs", () => {
  test("accepts only raster content types and bounded sizes", () => {
    const base = {
      role: "source_photo",
      content_type: "image/jpeg",
      display_filename: "portrait.jpg",
      claimed_byte_size: 1024,
    }
    assert.equal(CreateCommissionUploadIntentSchema.safeParse(base).success, true)
    assert.equal(
      CreateCommissionUploadIntentSchema.safeParse({ ...base, content_type: "image/svg+xml" }).success,
      false
    )
    assert.equal(
      CreateCommissionUploadIntentSchema.safeParse({ ...base, role: "thumbnail" }).success,
      false
    )
    assert.equal(
      CreateCommissionUploadIntentSchema.safeParse({
        ...base,
        claimed_byte_size: MAX_SOURCE_BYTE_SIZE + 1,
      }).success,
      false
    )
  })

  test("the upload URL is https, or plain http on loopback only", () => {
    const base = {
      asset_id: "casset_1",
      upload_token: "A".repeat(43),
      required_headers: {
        "content-type": "image/jpeg",
        "if-none-match": "*",
        "x-amz-meta-intent": "A".repeat(43),
      },
      max_bytes: 1024,
      expires_at: new Date().toISOString(),
    }
    const accepts = (upload_url) =>
      CommissionUploadIntentSchema.safeParse({ ...base, upload_url }).success

    assert.equal(accepts("https://bucket.example/v1/commissions/a/b.png?X-Amz-Signature=x"), true)
    assert.equal(accepts("http://127.0.0.1:9100/forma-upload-staging/v1/commissions/a/b.png?x=1"), true)
    assert.equal(accepts("http://localhost:9100/v1/commissions/a/b.png"), true)
    assert.equal(accepts("http://[::1]:9100/v1/commissions/a/b.png"), true)

    assert.equal(accepts("http://example.com/v1/commissions/a/b.png"), false)
    assert.equal(accepts("http://127.0.0.1.evil.example/b.png"), false)
    assert.equal(accepts("ftp://127.0.0.1/b.png"), false)
    assert.equal(accepts("not a url"), false)

    assert.equal(isAllowedUploadUrl("https://anywhere.example/x"), true)
    assert.equal(isAllowedUploadUrl("http://[::1]/x"), true)
    assert.equal(isAllowedUploadUrl("http://10.0.0.5:9100/x"), false)
  })

  test("finalize accepts an optional lowercase digest only", () => {
    assert.equal(
      FinalizeUploadInputSchema.safeParse({ claimed_byte_size: 10 }).success,
      true
    )
    assert.equal(
      FinalizeUploadInputSchema.safeParse({
        claimed_byte_size: 10,
        client_sha256_claim: "A".repeat(64),
      }).success,
      false
    )
  })
})

describe("proof actions", () => {
  test("require the exact revision being acted on", () => {
    assert.equal(
      ApproveProofSchema.safeParse({ expected_aggregate_version: 4, proof_revision: 2 }).success,
      true
    )
    assert.equal(
      ApproveProofSchema.safeParse({ expected_aggregate_version: 4 }).success,
      false
    )
    assert.equal(
      ApproveProofSchema.safeParse({
        expected_aggregate_version: 4,
        proof_revision: 2,
        status: "approved",
      }).success,
      false
    )
    assert.equal(
      RequestProofChangesSchema.safeParse({
        expected_aggregate_version: 4,
        proof_revision: 2,
        message: "  ",
      }).success,
      false
    )
  })
})

describe("public DTO", () => {
  test("has no field for a private key, hash or claim", () => {
    const shape = CommissionDtoSchema._def.shape
    const keys =
      typeof shape === "function" ? Object.keys(shape()) : Object.keys(shape)
    for (const forbidden of ["staging_key", "quarantine_key", "object_key", "sha256", "snapshot_sha256"]) {
      assert.equal(keys.includes(forbidden), false)
    }
  })
})

describe("media queue job", () => {
  const job = {
    job_id: "2f1c5f7e-3a5d-4c1b-9f5e-8d0f2b6a4c11",
    asset_id: "comasser_01M8QXKC1KQDG8P61DEV39A8XX",
    module: "commissions",
    owner_id: "com_01M8QXKC1KQDG8P61DEV39A8XX",
    kind: "source_photo",
    object_key:
      "v1/commissions/com_01M8QXKC1KQDG8P61DEV39A8XX/2f1c5f7e-3a5d-4c1b-9f5e-8d0f2b6a4c11/AbCdEfGhIjKlMnOpQrStUv.png",
    sha256: "a".repeat(64),
    byte_size: 1024,
    declared_content_type: "image/png",
    preview_put: {
      key: "v1/commissions/com_01M8QXKC1KQDG8P61DEV39A8XX/2f1c5f7e-3a5d-4c1b-9f5e-8d0f2b6a4c11/QrStUvWxYzAbCdEfGhIjKl.webp",
      url: "https://private.example.test/quarantine/preview.webp?X-Amz-Signature=x",
      headers: { "content-type": "image/webp", "if-none-match": "*" },
      expires_at: "2026-12-02T12:15:00.000Z",
    },
  }

  test("accepts the three job kinds and the strict shape", () => {
    for (const kind of ["source_photo", "proof", "final"]) {
      assert.equal(MediaQueueJobSchema.safeParse({ ...job, kind }).success, true)
    }
    assert.equal(MediaQueueJobSchema.safeParse({ ...job, kind: "render" }).success, false)
  })

  test("rejects a browser-shaped payload and a missing digest", () => {
    assert.equal(
      MediaQueueJobSchema.safeParse({ ...job, claimed_byte_size: 1 }).success,
      false
    )
    assert.equal(MediaQueueJobSchema.safeParse({ ...job, sha256: null }).success, false)
    assert.equal(MediaQueueJobSchema.safeParse({ ...job, job_id: "not-a-uuid" }).success, false)
  })

  test("private key pattern binds module, owner and a 22-character nonce", () => {
    assert.equal(PRIVATE_OBJECT_KEY_PATTERN.test(job.object_key), true)
    assert.equal(
      PRIVATE_OBJECT_KEY_PATTERN.test(job.object_key.replace("commissions", "commission")),
      false
    )
    assert.equal(PRIVATE_OBJECT_KEY_PATTERN.test(job.object_key.replace("QrStUv.png", "short.png")), false)
    assert.equal(PRIVATE_OBJECT_KEY_PATTERN.test(job.object_key.replace(".png", ".gif")), false)
  })
})

describe("worker media result", () => {
  test("accepts the shared normalized fixture", () => {
    const parsed = MediaResultSchema.safeParse(mediaResultFixture.normalized)
    assert.ok(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues))
    assert.equal(parsed.data.result, "normalized")
    assert.equal(parsed.data.schema_version, MEDIA_RESULT_SCHEMA_VERSION)
  })

  test("accepts the shared rejection fixture", () => {
    const parsed = MediaResultSchema.safeParse(mediaResultFixture.rejected)
    assert.ok(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues))
    assert.equal(parsed.data.retryable, false)
  })

  test("refuses a bumped schema version and an unknown field", () => {
    assert.equal(
      MediaResultSchema.safeParse({ ...mediaResultFixture.normalized, schema_version: 2 }).success,
      false
    )
    assert.equal(
      MediaResultSchema.safeParse({ ...mediaResultFixture.normalized, object_key: "v1/x" }).success,
      false
    )
    // A key is exactly what the worker must never send.
    assert.equal(
      MediaResultSchema.safeParse({ ...mediaResultFixture.rejected, object_key: "v1/x" }).success,
      false
    )
  })

  test("refuses a malformed digest, a zero dimension and an unknown reason", () => {
    const bad = [
      { ...mediaResultFixture.normalized, input_sha256: "not-a-digest" },
      { ...mediaResultFixture.normalized, source: { ...mediaResultFixture.normalized.source, width: 0 } },
      { ...mediaResultFixture.normalized, preview: { ...mediaResultFixture.normalized.preview, format: "png" } },
      { ...mediaResultFixture.rejected, reason: "E_NOPE" },
      { ...mediaResultFixture.rejected, retryable: "no" },
      { ...mediaResultFixture.normalized, kind: "final_boss" },
    ]
    for (const candidate of bad) {
      assert.equal(MediaResultSchema.safeParse(candidate).success, false, JSON.stringify(candidate))
    }
  })

  test("the reason list is the worker's list, not a second one", () => {
    assert.deepEqual(MEDIA_REJECTION_REASONS, [
      "E_JOB",
      "E_KEY",
      "E_SIZE",
      "E_STORE",
      "E_CHECKSUM",
      "E_MAGIC",
      "E_MIME",
      "E_ANIMATED",
      "E_PIXELS",
      "E_DECODE",
      "E_GEOMETRY",
      "E_SCAN",
      "E_INFECTED",
      "E_SCAN_TIMEOUT",
      "E_TIMEOUT",
      "E_OUTPUT",
      "E_RESULT",
    ])
  })
})

describe("canonical json", () => {
  test("sorts keys deterministically regardless of insertion order", () => {
    assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}')
    assert.equal(canonicalJson({ a: 2, b: 1 }), '{"a":2,"b":1}')
    assert.equal(
      canonicalJson({ z: { y: 1, x: [3, { b: 1, a: 2 }] } }),
      '{"z":{"x":[3,{"a":2,"b":1}],"y":1}}'
    )
  })

  test("drops undefined object entries but keeps array holes as null", () => {
    assert.equal(canonicalJson({ a: 1, b: undefined }), '{"a":1}')
    assert.equal(canonicalJson([1, undefined]), "[1,null]")
  })

  test("rejects non-finite numbers", () => {
    assert.throws(() => canonicalJson({ a: Number.POSITIVE_INFINITY }), TypeError)
    assert.throws(() => canonicalJson({ a: Number.NaN }), TypeError)
  })

  test("produces a stable digest for the same logical snapshot", () => {
    const one = createHash("sha256")
      .update(canonicalJson({ total_minor: 42000, currency_code: "ron" }))
      .digest("hex")
    const two = createHash("sha256")
      .update(canonicalJson({ currency_code: "ron", total_minor: 42000 }))
      .digest("hex")
    assert.equal(one, two)
    assert.equal(
      one,
      createHash("sha256").update('{"currency_code":"ron","total_minor":42000}').digest("hex")
    )
  })
})
