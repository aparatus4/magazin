import assert from "node:assert/strict"
import { test } from "node:test"

import { WorkerEnvError, parseWorkerEnv } from "../src/env.ts"

const base = {
  REDIS_URL: "redis://127.0.0.1:6379",
  R2_PRIVATE_ENDPOINT: "https://account.r2.cloudflarestorage.com",
  R2_UPLOAD_QUARANTINE_BUCKET: "forma-upload-quarantine",
  R2_WORKER_ACCESS_KEY_ID: "worker-key",
  R2_WORKER_SECRET_ACCESS_KEY: "worker-secret-value",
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

test("concurrency and clamav port are bounded", () => {
  assert.ok(expectIssues({ ...base, WORKER_CONCURRENCY: "9" }))
  assert.ok(expectIssues({ ...base, WORKER_CONCURRENCY: "0" }))
  assert.ok(expectIssues({ ...base, CLAMAV_PORT: "70000" }))
  assert.ok(expectIssues({ ...base, CLAMAV_TIMEOUT_MS: "60000" }))
  assert.equal(parseWorkerEnv({ ...base, WORKER_CONCURRENCY: "4" }).WORKER_CONCURRENCY, 4)
})

test("production requires TLS to Redis", () => {
  const issues = expectIssues({ ...base, NODE_ENV: "production" })
  assert.ok(issues?.some((issue) => issue.startsWith("REDIS_URL")))
  const ok = parseWorkerEnv({ ...base, NODE_ENV: "production", REDIS_URL: "rediss://default:pw@host:6379" })
  assert.equal(ok.NODE_ENV, "production")
})

test("unrelated variables are ignored rather than rejected", () => {
  const env = parseWorkerEnv({ ...base, DATABASE_URL: "postgres://x", STRIPE_API_KEY: "sk_test_x", HOME: "/home/x" })
  assert.equal(env.QUEUE_NAME, "forma-private-media-quarantine")
  assert.ok(!("STRIPE_API_KEY" in env))
})
