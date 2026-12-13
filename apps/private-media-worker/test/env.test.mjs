import assert from "node:assert/strict"
import { test } from "node:test"

import { WorkerEnvError, parseWorkerEnv } from "../src/env.ts"

const base = {
  REDIS_URL: "redis://127.0.0.1:6379",
  R2_PRIVATE_ENDPOINT: "https://account.r2.cloudflarestorage.com",
  R2_UPLOAD_QUARANTINE_BUCKET: "forma-upload-quarantine",
  R2_WORKER_ACCESS_KEY_ID: "worker-key",
  R2_WORKER_SECRET_ACCESS_KEY: "worker-secret-value",
  MEDUSA_RESULT_URL: "https://api.forma.test/internal/custom/media/results",
  MEDIA_RESULT_KEY_ID: "worker-2026-12",
  MEDIA_RESULT_SECRET: "0123456789abcdef0123456789abcdef",
}

const expectIssues = (env) => {
  try {
    parseWorkerEnv(env)
    return null
  } catch (error) {
    assert.ok(error instanceof WorkerEnvError, "expected WorkerEnvError")
    return error.issues
  }
}

test("a complete environment parses with documented defaults", () => {
  const env = parseWorkerEnv(base)
  assert.equal(env.QUEUE_NAME, "forma-private-media-quarantine")
  assert.equal(env.WORKER_CONCURRENCY, 2)
  assert.equal(env.CLAMAV_HOST, "127.0.0.1")
  assert.equal(env.CLAMAV_PORT, 3310)
  assert.equal(env.CLAMAV_TIMEOUT_MS, 10_000)
  assert.equal(env.R2_PRIVATE_REGION, "auto")
  assert.equal(env.NODE_ENV, "development")
  assert.ok(Object.isFrozen(env))
})

test("every missing required variable is reported", () => {
  const issues = expectIssues({})
  assert.ok(issues)
  const joined = issues.join(" ")
  for (const key of ["REDIS_URL", "R2_PRIVATE_ENDPOINT", "R2_UPLOAD_QUARANTINE_BUCKET", "R2_WORKER_ACCESS_KEY_ID", "R2_WORKER_SECRET_ACCESS_KEY"]) {
    assert.ok(joined.includes(key), `expected ${key} to be reported`)
  }
})

test("error text never echoes a value", () => {
  const issues = expectIssues({ ...base, R2_PRIVATE_ENDPOINT: "http://insecure.example" })
  assert.ok(issues)
  const joined = issues.join(" ")
  assert.ok(joined.includes("R2_PRIVATE_ENDPOINT"))
  assert.ok(!joined.includes("insecure.example"), "the value must not leak into the message")
  assert.ok(!joined.includes("worker-secret-value"))
})

test("empty strings behave as unset", () => {
  const issues = expectIssues({ ...base, R2_PRIVATE_ENDPOINT: "   " })
  assert.ok(issues?.some((issue) => issue.startsWith("R2_PRIVATE_ENDPOINT")))
})

test("non-https endpoints and malformed buckets are rejected", () => {
  assert.ok(expectIssues({ ...base, R2_PRIVATE_ENDPOINT: "http://x.example" }))
  assert.ok(expectIssues({ ...base, R2_UPLOAD_QUARANTINE_BUCKET: "Bucket_With_Upper" }))
  assert.ok(expectIssues({ ...base, R2_UPLOAD_QUARANTINE_BUCKET: "ab" }))
})

test("a loopback http endpoint is accepted in development", () => {
  // The dev S3 stand-in is plain http on loopback (apps/medusa/DEV-STORAGE.md).
  // Without this the worker cannot read it, so no local run can ever reach
  // `available` — which is exactly how long B-2 stayed open.
  for (const endpoint of [
    "http://127.0.0.1:9100",
    "http://localhost:9100",
    "http://[::1]:9100",
  ]) {
    const env = parseWorkerEnv({ ...base, R2_PRIVATE_ENDPOINT: endpoint })
    assert.equal(env.R2_PRIVATE_ENDPOINT, endpoint)
  }
})

test("the same loopback http endpoint is refused in production", () => {
  const issues = expectIssues({
    ...base,
    NODE_ENV: "production",
    REDIS_URL: "rediss://127.0.0.1:6379",
    R2_PRIVATE_ENDPOINT: "http://127.0.0.1:9100",
  })
  assert.ok(issues, "production accepted a plaintext storage endpoint")
  assert.ok(
    issues.some((issue) => issue.startsWith("R2_PRIVATE_ENDPOINT")),
    issues.join(" "),
  )
})

test("http off loopback is refused in every mode", () => {
  for (const endpoint of [
    "http://gateway.lan:9100",
    "http://10.0.0.5:9100",
    "http://localhost.evil.test:9100",
  ]) {
    assert.ok(expectIssues({ ...base, R2_PRIVATE_ENDPOINT: endpoint }), endpoint)
  }
})

test("the result sink may be plain http on an internal host", () => {
  // The app box posts to http://medusa:9000 and the sandbox compose to
  // http://10.0.0.2:9000 — both production, both private network. A loopback-only
  // rule refused the first one and the worker restart-looped.
  for (const sink of [
    "http://medusa:9000/internal/custom/media/results",
    "http://10.0.0.2:9000/internal/custom/media/results",
    "http://172.16.4.9:9000/internal/custom/media/results",
    "http://127.0.0.1:9000/internal/custom/media/results",
    "https://api.forma.test/internal/custom/media/results",
  ]) {
    const env = parseWorkerEnv({ ...base, MEDUSA_RESULT_URL: sink })
    assert.equal(env.MEDUSA_RESULT_URL, sink)
  }
})

test("a public plain-http result sink is still refused", () => {
  for (const sink of [
    "http://api.forma.test/internal/custom/media/results",
    "http://93.184.216.34/internal/custom/media/results",
  ]) {
    assert.ok(expectIssues({ ...base, MEDUSA_RESULT_URL: sink }), sink)
  }
})

test("production accepts the internal queue over plain redis", () => {
  // The app box's queue is `redis://:<pw>@valkey-queue:6379` on a compose
  // network: there is no TLS to terminate, and the instance is not reachable from
  // outside. Requiring rediss:// here made the worker restart-loop in production.
  const env = parseWorkerEnv({
    ...base,
    NODE_ENV: "production",
    REDIS_URL: "redis://:queue-password@valkey-queue:6379",
  })
  assert.equal(env.REDIS_URL, "redis://:queue-password@valkey-queue:6379")
})

test("production still refuses plain redis to a public host", () => {
  const issues = expectIssues({
    ...base,
    NODE_ENV: "production",
    REDIS_URL: "redis://queue.example.com:6379",
  })
  assert.ok(issues?.some((issue) => issue.startsWith("REDIS_URL")), String(issues))
})

test("concurrency and clamav port are bounded", () => {
  assert.ok(expectIssues({ ...base, WORKER_CONCURRENCY: "9" }))
  assert.ok(expectIssues({ ...base, WORKER_CONCURRENCY: "0" }))
  assert.ok(expectIssues({ ...base, CLAMAV_PORT: "70000" }))
  assert.ok(expectIssues({ ...base, CLAMAV_TIMEOUT_MS: "60000" }))
  assert.equal(parseWorkerEnv({ ...base, WORKER_CONCURRENCY: "4" }).WORKER_CONCURRENCY, 4)
})

test("production requires TLS to a public Redis, and accepts an internal one", () => {
  const issues = expectIssues({ ...base, NODE_ENV: "production", REDIS_URL: "redis://queue.example.com:6379" })
  assert.ok(issues?.some((issue) => issue.startsWith("REDIS_URL")))
  const internal = parseWorkerEnv({
    ...base,
    NODE_ENV: "production",
    REDIS_URL: "redis://:pw@valkey-queue:6379",
  })
  assert.equal(internal.NODE_ENV, "production")
  const ok = parseWorkerEnv({ ...base, NODE_ENV: "production", REDIS_URL: "rediss://default:secret@host:6379" })
  assert.equal(ok.NODE_ENV, "production")
})

test("the result sink accepts loopback http and refuses a remote one", () => {
  // A local Medusa over plain http is the same allowance the upload contract
  // makes for a presigned PUT; a remote http sink would carry a signature over
  // the wire in clear text.
  for (const url of [
    "http://127.0.0.1:9000/internal/custom/media/results",
    "http://localhost:9000/internal/custom/media/results",
  ]) {
    assert.equal(parseWorkerEnv({ ...base, MEDUSA_RESULT_URL: url }).MEDUSA_RESULT_URL, url)
  }
  assert.ok(expectIssues({ ...base, MEDUSA_RESULT_URL: "http://api.forma.test/x" }))
  assert.ok(expectIssues({ ...base, MEDUSA_RESULT_URL: "ftp://api.forma.test/x" }))
})

test("the result key is validated and never echoed", () => {
  assert.ok(expectIssues({ ...base, MEDIA_RESULT_KEY_ID: "has space" }))
  assert.ok(expectIssues({ ...base, MEDIA_RESULT_SECRET: "too-short" }))
  assert.ok(expectIssues({ ...base, MEDIA_RESULT_SECRET: "has whitespace inside the secret value ok" }))

  const issues = expectIssues({ ...base, MEDIA_RESULT_SECRET: "short" })
  assert.ok(issues?.some((issue) => issue.startsWith("MEDIA_RESULT_SECRET")))
  assert.ok(!issues.join(" ").includes("too-short"), "the value must not leak into the message")
  assert.equal(parseWorkerEnv(base).MEDIA_RESULT_TIMEOUT_MS, 10_000)
})

test("unrelated variables are ignored rather than rejected", () => {
  const env = parseWorkerEnv({ ...base, DATABASE_URL: "postgres://x", STRIPE_API_KEY: "sk_test_x", HOME: "/home/x" })
  assert.equal(env.QUEUE_NAME, "forma-private-media-quarantine")
  assert.ok(!("STRIPE_API_KEY" in env))
})

/* ------------------------------------------------------------------------- *
 * Mesh parser configuration (§9.7 items 2567/2568)
 * ------------------------------------------------------------------------- */

const mesh = {
  QUOTE_REDIS_URL: "redis://127.0.0.1:6380",
  QUOTE_RESULT_URL: "https://api.forma.test/internal/custom/quotes/analysis-results",
  QUOTE_FAILURE_URL: "https://api.forma.test/internal/custom/quotes/analysis-failures",
  QUOTE_RESULT_KEY_ID: "mesh-result-2026-12",
  QUOTE_RESULT_SECRET: "0123456789abcdef0123456789abcdef",
  QUOTE_FAILURE_KEY_ID: "mesh-failure-2026-12",
  QUOTE_FAILURE_SECRET: "fedcba9876543210fedcba9876543210",
  PARSER_RUNNER_URL: "http://10.0.0.3:8787",
  PARSER_RUNNER_SECRET: "r".repeat(40),
}

test("the mesh pipeline is off unless its Redis URL is set", () => {
  const env = parseWorkerEnv(base)
  assert.equal(env.QUOTE_REDIS_URL, undefined)
  assert.equal(env.PARSER_SANDBOX_MODE, "direct")
  assert.equal(env.PARSER_TIMEOUT_MS, 60_000)
  assert.equal(env.PARSER_PYTHON, "python3")
})

test("enabling the mesh consumer demands every credential it reports with", () => {
  const env = parseWorkerEnv({ ...base, ...mesh })
  assert.equal(env.QUOTE_RESULT_KEY_ID, "mesh-result-2026-12")

  for (const key of [
    "QUOTE_RESULT_URL",
    "QUOTE_FAILURE_URL",
    "QUOTE_RESULT_KEY_ID",
    "QUOTE_RESULT_SECRET",
    "QUOTE_FAILURE_KEY_ID",
    "QUOTE_FAILURE_SECRET",
  ]) {
    const without = { ...base, ...mesh }
    delete without[key]
    const issues = expectIssues(without)
    assert.ok(
      issues?.some((issue) => issue.startsWith(key)),
      `expected ${key} to be required when QUOTE_REDIS_URL is set`,
    )
  }
})

test("the mesh queue may share the worker queue instance", () => {
  // It must be an instance the Medusa producer can reach (D-53). Sharing the
  // media worker's queue instance is the deployment that already exists; a
  // boot-time prohibition made every honouring deployment a queue with no
  // consumer, so the separation enforced here is only "you must name it".
  const env = parseWorkerEnv({ ...base, ...mesh, QUOTE_REDIS_URL: base.REDIS_URL })
  assert.equal(env.QUOTE_REDIS_URL, base.REDIS_URL)
})

test("production will not run the mesh parser without kernel isolation", () => {
  const secure = {
    ...base,
    ...mesh,
    NODE_ENV: "production",
    REDIS_URL: "rediss://default:secret@host:6379",
    QUOTE_REDIS_URL: "rediss://default:secret@quote-host:6379",
  }
  const issues = expectIssues(secure)
  assert.ok(issues?.some((issue) => issue.startsWith("PARSER_SANDBOX_MODE")))

  const runsc = parseWorkerEnv({ ...secure, PARSER_SANDBOX_MODE: "runsc" })
  assert.equal(runsc.PARSER_SANDBOX_MODE, "runsc")
})

test("production requires TLS to the parse queue too, because it carries the object key", () => {
  const issues = expectIssues({
    ...base,
    ...mesh,
    NODE_ENV: "production",
    PARSER_SANDBOX_MODE: "runsc",
    REDIS_URL: "rediss://default:secret@host:6379",
    QUOTE_REDIS_URL: "redis://quote.example.com:6379",
  })
  assert.ok(issues?.some((issue) => issue.startsWith("QUOTE_REDIS_URL")))

  // An internal parse queue is the same allowance as an internal media queue.
  const internal = parseWorkerEnv({
    ...base,
    ...mesh,
    NODE_ENV: "production",
    PARSER_SANDBOX_MODE: "runsc",
    REDIS_URL: "rediss://default:secret@host:6379",
    QUOTE_REDIS_URL: "redis://:pw@valkey-queue:6379",
  })
  assert.equal(internal.QUOTE_REDIS_URL, "redis://:pw@valkey-queue:6379")
})

test("a runsc deployment must name the runner it will use", () => {
  const runsc = { ...base, ...mesh, PARSER_SANDBOX_MODE: "runsc" }

  for (const key of ["PARSER_RUNNER_URL", "PARSER_RUNNER_SECRET"]) {
    const without = { ...runsc }
    delete without[key]
    const issues = expectIssues(without)
    assert.ok(
      issues?.some((issue) => issue.startsWith(key)),
      `expected ${key} to be required when PARSER_SANDBOX_MODE=runsc`,
    )
  }

  const env = parseWorkerEnv(runsc)
  assert.equal(env.PARSER_RUNNER_URL, "http://10.0.0.3:8787")
  assert.equal(env.PARSER_RUNNER_SECRET, "r".repeat(40))

  // The channel is private; a public plaintext origin stays refused.
  assert.ok(
    expectIssues({ ...runsc, PARSER_RUNNER_URL: "http://runner.example.com:8787" })?.some((issue) =>
      issue.startsWith("PARSER_RUNNER_URL"),
    ),
  )
  assert.ok(expectIssues({ ...runsc, PARSER_RUNNER_SECRET: "short" })?.some((issue) => issue.startsWith("PARSER_RUNNER_SECRET")))
})

test("the parser wall clock is bounded", () => {
  assert.ok(expectIssues({ ...base, ...mesh, PARSER_TIMEOUT_MS: "0" }))
  assert.ok(expectIssues({ ...base, ...mesh, PARSER_TIMEOUT_MS: "600000" }))
  assert.ok(expectIssues({ ...base, ...mesh, PARSER_SANDBOX_MODE: "chroot" }))
})
