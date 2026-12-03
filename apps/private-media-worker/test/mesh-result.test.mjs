import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { MeshAnalysisResultSchema, resultMatchesJob } from "../src/mesh-result.ts"

/**
 * Parity with `@forma/contracts/mesh-analysis`.
 *
 * Both halves read `packages/contracts/test/fixtures/mesh-analysis.json`; a
 * one-sided edit of the union fails the contracts suite or this one.
 */
const fixture = JSON.parse(
  readFileSync(join("..", "..", "packages", "contracts", "test", "fixtures", "mesh-analysis.json"), "utf8"),
)

test("the worker accepts every shared result fixture", () => {
  for (const name of ["valid", "review_required", "rejected"]) {
    const parsed = MeshAnalysisResultSchema.safeParse(fixture[name])
    assert.ok(parsed.success, `${name}: ${parsed.success ? "" : JSON.stringify(parsed.error.issues)}`)
  }
})

test("a document carrying a path, a key or a trace is refused", () => {
  for (const extra of [
    { object_key: "v1/quotes/q/a/b.stl" },
    { path: "/tmp/input.bin" },
    { stderr: "Traceback (most recent call last)" },
  ]) {
    assert.equal(MeshAnalysisResultSchema.safeParse({ ...fixture.valid, ...extra }).success, false)
  }
})

test("a rejection carries a code and no geometry", () => {
  assert.equal(
    MeshAnalysisResultSchema.safeParse({ ...fixture.rejected, volume_mm3: 12 }).success,
    false,
  )
})

test("the document must describe the job that was run", () => {
  const job = {
    job_id: fixture.valid.job_id,
    asset_id: fixture.valid.asset_id,
    spec_revision: fixture.valid.spec_revision,
    sha256: fixture.valid.input_sha256,
  }

  assert.deepEqual(resultMatchesJob(fixture.valid, job), { ok: true })
  assert.deepEqual(resultMatchesJob({ ...fixture.valid, job_id: "11111111-1111-4111-8111-111111111111" }, job), {
    ok: false,
    code: "JOB_MISMATCH",
  })
  assert.deepEqual(resultMatchesJob({ ...fixture.valid, asset_id: "qasset_other" }, job), {
    ok: false,
    code: "ASSET_MISMATCH",
  })
  assert.deepEqual(resultMatchesJob({ ...fixture.valid, spec_revision: 2 }, job), {
    ok: false,
    code: "STALE_REVISION",
  })
  assert.deepEqual(
    resultMatchesJob({ ...fixture.valid, input_sha256: "a".repeat(64) }, job),
    { ok: false, code: "HASH_MISMATCH" },
  )
})
