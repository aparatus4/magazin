import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import {
  QUOTE_ANALYSIS_JOB_NAME,
  QUOTE_ANALYSIS_QUEUE_NAME,
  QuoteAnalysisJobSchema,
  jobExtension,
} from "../src/job-schema.ts"

/**
 * Parity with Medusa's copy of the job contract (D-52).
 *
 * The worker image ships without `@forma/contracts`, so this package keeps its
 * own schema. Both halves read the same fixture
 * (`packages/contracts/test/fixtures/quote-analysis-job.json`): the contracts
 * suite proves the producer can emit it, this suite proves the consumer accepts
 * it. A one-sided edit fails one of the two.
 */
const fixture = JSON.parse(
  readFileSync(join("..", "..", "packages", "contracts", "test", "fixtures", "quote-analysis-job.json"), "utf8"),
)

test("the worker accepts the shared job fixture", () => {
  const parsed = QuoteAnalysisJobSchema.safeParse(fixture)
  assert.ok(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues))
  assert.equal(jobExtension(parsed.data), "stl")
})

test("the queue and job names match the contract", () => {
  // Pinned as literals on purpose: the producer builds its queue from the
  // contract, so a rename on one side must be a failing test, not a silent
  // queue that nobody consumes.
  assert.equal(QUOTE_ANALYSIS_QUEUE_NAME, "forma-quote-analysis")
  assert.equal(QUOTE_ANALYSIS_JOB_NAME, "quote.mesh-analysis")
})

test("a job without its object key is refused", () => {
  const { object_key: _omitted, ...withoutKey } = fixture
  assert.equal(QuoteAnalysisJobSchema.safeParse(withoutKey).success, false)
})

test("a key that names another quote, another module or a non-mesh file is refused", () => {
  const quoteId = fixture.quote_id
  const publicId = "3f8a1e9c-4b7d-4e2a-9c1b-0d6e5f4a3b2c"
  const nonce = "A".repeat(22)
  for (const object_key of [
    `v1/quotes/quo_other/${publicId}/${nonce}.stl`,
    `v1/commissions/${quoteId}/${publicId}/${nonce}.stl`,
    `v1/quotes/${quoteId}/${publicId}/${nonce}.png`,
    `v1/quotes/${quoteId}/${publicId}/${nonce}.stl?x=1`,
    `${publicId}/${nonce}.stl`,
  ]) {
    assert.equal(
      QuoteAnalysisJobSchema.safeParse({ ...fixture, object_key }).success,
      false,
      object_key,
    )
  }
})

test("the payload is strict: a size, a filename or a path cannot ride along", () => {
  for (const extra of [{ byte_size: 134 }, { filename: "model.stl" }, { path: "/tmp/x" }]) {
    assert.equal(QuoteAnalysisJobSchema.safeParse({ ...fixture, ...extra }).success, false)
  }
})

test("a non-uuid job id, a bad digest and a zero revision are refused", () => {
  for (const patch of [
    { job_id: "job-1" },
    { sha256: "not-a-digest" },
    { spec_revision: 0 },
  ]) {
    assert.equal(QuoteAnalysisJobSchema.safeParse({ ...fixture, ...patch }).success, false)
  }
})
