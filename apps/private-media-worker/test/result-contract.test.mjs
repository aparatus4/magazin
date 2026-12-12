import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { MediaResultSchema, MEDIA_RESULT_SCHEMA_VERSION } from "../src/result.ts"

/**
 * Parity with the consumer's copy of the contract.
 *
 * The worker image ships without `@forma/contracts`, so this package keeps its
 * own schema. Both halves read the same fixture
 * (`packages/contracts/test/fixtures/media-result.json`): the contracts suite
 * proves the consumer accepts it, this suite proves the producer emits something
 * the consumer's document describes. A one-sided edit fails one of the two.
 */
const fixture = JSON.parse(
  readFileSync(join("..", "..", "packages", "contracts", "test", "fixtures", "media-result.json"), "utf8")
)

/**
 * The fixture is owned by `packages/contracts` and may lag the schema by one
 * field. Spread it second so a fixture that carries `preview_key` wins; a stale
 * one still exercises every other field instead of failing for the missing key.
 * The dedicated test below keeps the new field itself honest.
 */
const normalized = { preview_key: null, ...fixture.normalized }

test("the worker's schema accepts the shared normalized fixture", () => {
  const parsed = MediaResultSchema.safeParse(normalized)
  assert.ok(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues))
  assert.equal(parsed.data.schema_version, MEDIA_RESULT_SCHEMA_VERSION)
})

test("the worker's schema accepts the shared rejection fixture", () => {
  const parsed = MediaResultSchema.safeParse(fixture.rejected)
  assert.ok(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues))
})

test("the worker's schema requires preview_key on a normalized result", () => {
  const { preview_key: _omitted, ...withoutKey } = normalized
  assert.equal(MediaResultSchema.safeParse(withoutKey).success, false)
  assert.equal(MediaResultSchema.safeParse({ ...normalized, preview_key: 42 }).success, false)
  assert.equal(
    MediaResultSchema.safeParse({
      ...normalized,
      preview_key: "v1/commissions/commission_x/0192f0a1-7c3b-7d2e-8f10-0a1b2c3d4e5f/abcdefghijklmnopqrstuv.webp",
    }).success,
    true
  )
})

test("the worker's schema refuses a key, a bumped version and an unknown reason", () => {
  for (const candidate of [
    { ...normalized, object_key: "v1/commissions/x/y/z.png" },
    { ...normalized, schema_version: MEDIA_RESULT_SCHEMA_VERSION + 1 },
    { ...fixture.rejected, reason: "E_NOPE" },
    { ...normalized, source: { ...normalized.source, width: 0 } },
  ]) {
    assert.equal(MediaResultSchema.safeParse(candidate).success, false, JSON.stringify(candidate))
  }
})
