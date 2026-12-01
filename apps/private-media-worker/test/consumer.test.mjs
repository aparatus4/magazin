import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { test } from "node:test"

import sharp from "sharp"

import { MediaJobSchema, processMediaJob } from "../src/consumer.ts"
import { MediaResultSchema } from "../src/result.ts"

const OWNER = "commission_01M8QXKC1KQDG8P61DEV39A8XX"
const ASSET = "0192f0a1-7c3b-7d2e-8f10-0a1b2c3d4e5f"
const NONCE = "abcdefghijklmnopqrstuv"

const jpegBytes = await sharp({ create: { width: 32, height: 20, channels: 3, background: "#123456" } })
  .jpeg()
  .toBuffer()
const pngBytes = await sharp({ create: { width: 32, height: 20, channels: 3, background: "#123456" } })
  .png()
  .toBuffer()

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex")

const job = (overrides = {}) => ({
  job_id: "2f1c0a3e-8b1d-4a2f-9c3e-5d6a7b8c9d0e",
  asset_id: "asset_01ABC",
  module: "commissions",
  owner_id: OWNER,
  kind: "source_photo",
  object_key: `v1/commissions/${OWNER}/${ASSET}/${NONCE}.jpg`,
  sha256: sha256(jpegBytes),
  byte_size: jpegBytes.byteLength,
  declared_content_type: "image/jpeg",
  ...overrides,
})

const storeReturning = (bytes, overrides = {}) => ({
  calls: [],
  async read(key, options) {
    this.calls.push({ key, options })
    if (overrides.error) throw overrides.error
    if (options?.expectedSha256 && options.expectedSha256 !== sha256(bytes)) {
      const error = new Error("sha")
      error.code = "E_CHECKSUM"
      throw error
    }
    return { bytes, sha256: sha256(bytes), byteLength: bytes.byteLength }
  },
})

const scannerReturning = (verdict) => ({
  calls: 0,
  async scan() {
    this.calls += 1
    return verdict
  },
  async ping() {
    return true
  },
})

const sandboxReturning = (impl) => {
  const run = async (bytes) => {
    run.calls += 1
    return impl(bytes)
  }
  run.calls = 0
  return run
}

const goodSandbox = () =>
  sandboxReturning(async () => ({
    preview: Buffer.from("webp-bytes"),
    source: { format: "jpeg", width: 32, height: 20, bytes: jpegBytes.byteLength },
    previewMeta: { format: "webp", width: 32, height: 20, bytes: 10, sha256: sha256(Buffer.from("webp-bytes")) },
  }))

const run = (payload, deps) => processMediaJob(payload, { now: () => new Date("2026-12-01T10:00:00.000Z"), ...deps })

test("the job schema is strict about every field", () => {
  assert.ok(MediaJobSchema.safeParse(job()).success)
  assert.ok(!MediaJobSchema.safeParse({ ...job(), extra: true }).success)
  assert.ok(!MediaJobSchema.safeParse({ ...job(), module: "quotes" }).success)
  assert.ok(!MediaJobSchema.safeParse({ ...job(), declared_content_type: "image/gif" }).success)
  assert.ok(!MediaJobSchema.safeParse({ ...job(), job_id: "not-a-uuid" }).success)
})

test("a malformed job is rejected as E_JOB without touching storage", async () => {
  const store = storeReturning(jpegBytes)
  const { result } = await run({ nope: true }, { store, scanner: scannerReturning({ verdict: "clean" }), sandbox: goodSandbox() })
  assert.equal(result.result, "rejected")
  assert.equal(result.reason, "E_JOB")
  assert.equal(store.calls.length, 0)
})

test("a key for another owner is E_KEY", async () => {
  const store = storeReturning(jpegBytes)
  const { result } = await run(job({ owner_id: "commission_OTHER" }), {
    store,
    scanner: scannerReturning({ verdict: "clean" }),
    sandbox: goodSandbox(),
  })
  assert.equal(result.reason, "E_KEY")
  assert.equal(store.calls.length, 0)
})

test("an extension that contradicts the declared type is E_MIME", async () => {
  const store = storeReturning(jpegBytes)
  const { result } = await run(job({ declared_content_type: "image/png" }), {
    store,
    scanner: scannerReturning({ verdict: "clean" }),
    sandbox: goodSandbox(),
  })
  assert.equal(result.reason, "E_MIME")
  assert.equal(store.calls.length, 0)
})

test("a claimed size above the cap is refused before reading", async () => {
  const store = storeReturning(jpegBytes)
  const { result } = await run(job({ byte_size: 21 * 1024 * 1024 }), {
    store,
    scanner: scannerReturning({ verdict: "clean" }),
    sandbox: goodSandbox(),
  })
  assert.equal(result.reason, "E_SIZE")
  assert.equal(store.calls.length, 0)
})

test("a digest mismatch from storage is E_CHECKSUM and non-retryable", async () => {
  const store = storeReturning(jpegBytes)
  const { result } = await run(job({ sha256: "a".repeat(64) }), {
    store,
    scanner: scannerReturning({ verdict: "clean" }),
    sandbox: goodSandbox(),
  })
  assert.equal(result.reason, "E_CHECKSUM")
  assert.equal(result.retryable, false)
})

test("bytes that are not the declared format are E_MAGIC", async () => {
  const store = storeReturning(pngBytes)
  const { result } = await run(job({ sha256: sha256(pngBytes) }), {
    store,
    scanner: scannerReturning({ verdict: "clean" }),
    sandbox: goodSandbox(),
  })
  assert.equal(result.reason, "E_MAGIC")
})

test("an infected file is E_INFECTED and never reaches the decoder", async () => {
  const sandbox = goodSandbox()
  const { result } = await run(job(), {
    store: storeReturning(jpegBytes),
    scanner: scannerReturning({ verdict: "infected", signature: "Eicar-Test-Signature" }),
    sandbox,
  })
  assert.equal(result.reason, "E_INFECTED")
  assert.equal(result.retryable, false)
  assert.equal(sandbox.calls, 0)
})

test("a scanner outage is retryable; a decoder timeout is retryable", async () => {
  const scanDown = await run(job(), {
    store: storeReturning(jpegBytes),
    scanner: scannerReturning({ verdict: "error", code: "E_SCAN" }),
    sandbox: goodSandbox(),
  })
  assert.equal(scanDown.result.reason, "E_SCAN")
  assert.equal(scanDown.result.retryable, true)

  const timingOut = sandboxReturning(async () => {
    const error = new Error("E_TIMEOUT")
    error.code = "E_TIMEOUT"
    throw error
  })
  const { result } = await run(job(), {
    store: storeReturning(jpegBytes),
    scanner: scannerReturning({ verdict: "clean" }),
    sandbox: timingOut,
  })
  assert.equal(result.reason, "E_TIMEOUT")
  assert.equal(result.retryable, true)
})

test("a storage failure is E_STORE and retryable", async () => {
  const error = new Error("E_STORE")
  error.code = "E_STORE"
  const { result } = await run(job(), {
    store: storeReturning(jpegBytes, { error }),
    scanner: scannerReturning({ verdict: "clean" }),
    sandbox: goodSandbox(),
  })
  assert.equal(result.reason, "E_STORE")
  assert.equal(result.retryable, true)
})

test("the happy path returns a schema-valid, PII-free result with the preview bytes", async () => {
  const store = storeReturning(jpegBytes)
  const { result, preview } = await run(job(), {
    store,
    scanner: scannerReturning({ verdict: "clean" }),
    sandbox: goodSandbox(),
  })

  assert.equal(MediaResultSchema.safeParse(result).success, true)
  assert.equal(result.result, "normalized")
  assert.equal(result.scan, "clean")
  assert.equal(result.exif_stripped, true)
  assert.equal(result.input_sha256, sha256(jpegBytes))
  assert.equal(result.normalized_at, "2026-12-01T10:00:00.000Z")
  assert.equal(result.job_id, job().job_id)
  assert.ok(preview)

  const serialized = JSON.stringify(result)
  assert.ok(!serialized.includes(job().object_key), "the object key must not appear in the result")
  assert.ok(!serialized.includes(OWNER), "the owner id must not appear in the result")
  assert.equal(store.calls[0].options.maxBytes, 20 * 1024 * 1024)
})

test("the result carries no customer filename or URL", async () => {
  const { result } = await run(job(), {
    store: storeReturning(jpegBytes),
    scanner: scannerReturning({ verdict: "clean" }),
    sandbox: goodSandbox(),
  })
  const serialized = JSON.stringify(result)
  assert.ok(!serialized.includes("https://"))
  assert.ok(!serialized.includes(".jpg"))
})
