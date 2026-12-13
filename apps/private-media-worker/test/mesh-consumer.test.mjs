import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { QUOTE_INTAKE_MAX_BYTES, assertQueueJobIdentity, processMeshJob } from "../src/mesh-consumer.ts"
import { QuarantineStoreError } from "../src/r2-reader.ts"
import { MeshSandboxError } from "../src/sandbox/adapter.ts"

/**
 * The supervisor's decision table (PLAN.md §9.7 items 2567/2590).
 *
 * Every dependency is injected: no Redis, no bucket, no Python. What is proved
 * here is which of the two documents reaches Medusa for each failure, and that
 * a document describing another job never reaches it at all.
 */
const job = JSON.parse(
  readFileSync(join("..", "..", "packages", "contracts", "test", "fixtures", "quote-analysis-job.json"), "utf8"),
)
const fixtures = JSON.parse(
  readFileSync(join("..", "..", "packages", "contracts", "test", "fixtures", "mesh-analysis.json"), "utf8"),
)
const validResult = fixtures.valid

const bytes = Buffer.from("solid cube\nendsolid cube\n", "utf8")

function deps(overrides = {}) {
  const calls = { reads: [], sandboxContexts: [], delivered: [], reported: [] }
  const base = {
    store: {
      async read(key, options) {
        calls.reads.push({ key, options })
        return { bytes, sha256: job.sha256, byteLength: bytes.byteLength }
      },
    },
    sandbox: async (input, context) => {
      calls.sandboxContexts.push({ input, context })
      return validResult
    },
    deliverResult: async (result) => {
      calls.delivered.push(result)
    },
    reportFailure: async (failure) => {
      calls.reported.push(failure)
    },
    ...overrides,
  }
  return { deps: base, calls }
}

test("a valid parse is delivered, and the read is bounded and digest-checked", async () => {
  const { deps: d, calls } = deps()
  const outcome = await processMeshJob(job, d)

  assert.equal(outcome.kind, "delivered")
  assert.equal(calls.reads.length, 1)
  assert.equal(calls.reads[0].key, job.object_key)
  assert.equal(calls.reads[0].options.maxBytes, QUOTE_INTAKE_MAX_BYTES)
  assert.equal(calls.reads[0].options.expectedSha256, job.sha256)
  assert.equal(calls.sandboxContexts[0].context.extension, "stl")
  assert.equal(calls.sandboxContexts[0].context.sha256, job.sha256)
  assert.equal(calls.delivered.length, 1)
  assert.deepEqual(calls.reported, [])
})

test("a replayed refused file is delivered as a rejection, not reported as a failure", async () => {
  const { deps: d, calls } = deps({ sandbox: async () => fixtures.rejected })
  const outcome = await processMeshJob(job, d)

  assert.equal(outcome.kind, "delivered")
  assert.equal(calls.delivered[0].result, "rejected")
  assert.deepEqual(calls.reported, [])
})

test("a checksum disagreement with the stored object is permanent, not a retry", async () => {
  const { deps: d, calls } = deps({
    store: {
      async read() {
        throw new QuarantineStoreError("E_CHECKSUM")
      },
    },
  })
  const outcome = await processMeshJob(job, d)

  assert.equal(outcome.kind, "reported")
  assert.equal(outcome.failure.failure_code, "sandbox_exit")
  assert.deepEqual(calls.delivered, [])
  assert.deepEqual(calls.reported, [
    {
      job_id: job.job_id,
      asset_id: job.asset_id,
      spec_revision: job.spec_revision,
      failure_code: "sandbox_exit",
    },
  ])
})

test("a missing object is transient", async () => {
  const { deps: d } = deps({
    store: {
      async read() {
        throw new QuarantineStoreError("E_STORE")
      },
    },
  })
  const outcome = await processMeshJob(job, d)
  assert.equal(outcome.failure.failure_code, "transient_parser_error")
})

test("a sandbox timeout and a sandbox exit keep their own codes", async () => {
  for (const [thrown, expected] of [
    ["timeout", "timeout"],
    ["resource_limit", "resource_limit"],
    ["sandbox_exit", "sandbox_exit"],
    ["transient_parser_error", "transient_parser_error"],
  ]) {
    const { deps: d } = deps({
      sandbox: async () => {
        throw new MeshSandboxError(thrown)
      },
    })
    const outcome = await processMeshJob(job, d)
    assert.equal(outcome.kind, "reported")
    assert.equal(outcome.failure.failure_code, expected)
  }
})

test("a document that names another asset is never delivered", async () => {
  const { deps: d, calls } = deps({
    sandbox: async () => ({ ...validResult, asset_id: "qasset_someone_else" }),
  })
  const outcome = await processMeshJob(job, d)

  assert.equal(outcome.kind, "reported")
  assert.equal(outcome.failure.failure_code, "sandbox_exit")
  assert.deepEqual(calls.delivered, [])
})

test("a document that invents a digest is never delivered", async () => {
  const { deps: d, calls } = deps({
    sandbox: async () => ({ ...validResult, input_sha256: "b".repeat(64) }),
  })
  const outcome = await processMeshJob(job, d)

  assert.equal(outcome.kind, "reported")
  assert.deepEqual(calls.delivered, [])
})

test("a malformed queue message is ignored: it names no job to report against", async () => {
  const { deps: d, calls } = deps()
  const outcome = await processMeshJob({ job_id: "not-a-uuid" }, d)

  assert.equal(outcome.kind, "ignored")
  assert.equal(outcome.reason, "E_JOB")
  assert.deepEqual(calls.reads, [])
  assert.deepEqual(calls.delivered, [])
  assert.deepEqual(calls.reported, [])
})

test("a failure report that cannot be delivered fails the job", async () => {
  const { deps: d } = deps({
    store: {
      async read() {
        throw new QuarantineStoreError("E_SIZE")
      },
    },
    reportFailure: async () => {
      throw new Error("sink down")
    },
  })
  await assert.rejects(() => processMeshJob(job, d), /sink down/)
})

test("the intake ceiling matches the contract's 25 MiB", () => {
  // The worker image cannot import @forma/contracts; the contracts suite pins
  // the same number (D-40), so a drift shows up as two failing suites.
  assert.equal(QUOTE_INTAKE_MAX_BYTES, 25 * 1024 * 1024)
})

test("a queue id that disagrees with the payload fails the job instead of acking it", () => {
  assert.doesNotThrow(() => assertQueueJobIdentity(job.job_id, job))
  // BullMQ's id is a string; a mismatch means a producer bug or a foreign
  // writer, and the asset has already spent an attempt.
  assert.throws(() => assertQueueJobIdentity("some-other-id", job), /JOB_IDENTITY_MISMATCH/)
  // No claimed id (a malformed payload) is a schema problem, not an identity
  // problem: the job schema refuses it a moment later with E_JOB.
  assert.doesNotThrow(() => assertQueueJobIdentity("some-id", {}))
  assert.doesNotThrow(() => assertQueueJobIdentity("some-id", null))
  assert.doesNotThrow(() => assertQueueJobIdentity(undefined, job))
})
