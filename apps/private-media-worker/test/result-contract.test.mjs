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

test("the worker's schema accepts the shared normalized fixture", () => {
  const parsed = MediaResultSchema.safeParse(fixture.normalized)
  assert.ok(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues))
  assert.equal(parsed.data.schema_version, MEDIA_RESULT_SCHEMA_VERSION)
})

test("the worker's schema accepts the shared rejection fixture", () => {
  const parsed = MediaResultSchema.safeParse(fixture.rejected)
  assert.ok(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues))
})

test("the worker's schema refuses a key, a bumped version and an unknown reason", () => {
  for (const candidate of [
    { ...fixture.normalized, object_key: "v1/commissions/x/y/z.png" },
    { ...fixture.normalized, schema_version: MEDIA_RESULT_SCHEMA_VERSION + 1 },
    { ...fixture.rejected, reason: "E_NOPE" },
    { ...fixture.normalized, source: { ...fixture.normalized.source, width: 0 } },
  ]) {
    assert.equal(MediaResultSchema.safeParse(candidate).success, false, JSON.stringify(candidate))
  }
})
