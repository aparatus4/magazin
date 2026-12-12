import assert from "node:assert/strict"
import test from "node:test"

import { CmsEnvValidationError, cmsEnv, parseCmsEnv } from "../src/lib/env.ts"

/**
 * A build is not a deployment. `next build` runs with NODE_ENV=production and
 * no deployment configuration, so it must accept the checkout's own `.env`
 * (a placeholder secret, a loopback origin) while `next start` — which has no
 * NEXT_PHASE — still refuses both. These cases pin that split, and the last
 * one pins the wiring rather than the pure function.
 */

const SECRET = "9f4c2a71e0b83d5614af7c2e9b0d38a1c6e5f470"

const checkoutEnv = (overrides = {}) => ({
  NODE_ENV: "production",
  DATABASE_URL: "postgres://forma:local-only@localhost:5432/forma_cms",
  PAYLOAD_SECRET: SECRET,
  CMS_PUBLIC_URL: "http://localhost:3001",
  ...overrides,
})

const issuesOf = (fn) => {
  try {
    fn()
  } catch (error) {
    assert.ok(error instanceof CmsEnvValidationError, `expected CmsEnvValidationError, got ${error}`)
    return error.issues
  }
  assert.fail("expected the parse to fail")
}

/** Runs a parse while collecting the warnings it prints, so the relaxed values are pinned too. */
const withWarnings = (fn) => {
  const messages = []
  const original = console.warn
  console.warn = (...args) => messages.push(args.join(" "))
  try {
    return { value: fn(), messages }
  } finally {
    console.warn = original
  }
}

test("a production build accepts the checkout's loopback env, secret included", () => {
  const { value: env, messages } = withWarnings(() =>
    parseCmsEnv(checkoutEnv({ PAYLOAD_SECRET: "dev-placeholder-secret-not-for-deploy" }), {
      mode: "build",
    })
  )

  assert.equal(env.CMS_PUBLIC_URL, "http://localhost:3001")
  assert.equal(env.PAYLOAD_SECRET, "dev-placeholder-secret-not-for-deploy")
  assert.equal(messages.length, 1, "one warning per relaxed value, and nothing else")
  assert.match(messages[0], /PAYLOAD_SECRET/)
})

test("a build names every relaxed value in a warning of its own", () => {
  const { messages } = withWarnings(() =>
    parseCmsEnv(
      checkoutEnv({
        DATABASE_URL: "postgres://replace_user:replace_me@localhost:5432/forma_cms",
        PAYLOAD_SECRET: "dev-placeholder-secret-not-for-deploy",
      }),
      { mode: "build" }
    )
  )

  assert.equal(messages.length, 2)
  assert.match(messages.join("\n"), /DATABASE_URL/)
  assert.match(messages.join("\n"), /PAYLOAD_SECRET/)
})

test("a production server refuses the same env, and names both variables", () => {
  const issues = issuesOf(() =>
    parseCmsEnv(checkoutEnv({ PAYLOAD_SECRET: "dev-placeholder-secret-not-for-deploy" }), {
      mode: "runtime",
    })
  )

  assert.deepEqual(
    issues.map((issue) => issue.variable).sort(),
    ["CMS_PUBLIC_URL", "PAYLOAD_SECRET"]
  )
  assert.match(issues.find((i) => i.variable === "CMS_PUBLIC_URL").reason, /https in production/)
})

test("runtime is the default, so a caller that says nothing keeps the strict rules", () => {
  const issues = issuesOf(() => parseCmsEnv(checkoutEnv()))

  assert.equal(issues.length, 1)
  assert.equal(issues[0].variable, "CMS_PUBLIC_URL")
})

test("a build still refuses a missing secret", () => {
  const env = checkoutEnv()
  delete env.PAYLOAD_SECRET

  const issues = issuesOf(() => parseCmsEnv(env, { mode: "build" }))

  assert.deepEqual(
    issues.map((issue) => issue.variable),
    ["PAYLOAD_SECRET"]
  )
  assert.match(issues[0].reason, /required/)
})

test("a build still refuses a secret shorter than 32 characters", () => {
  const issues = issuesOf(() => parseCmsEnv(checkoutEnv({ PAYLOAD_SECRET: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d" }), { mode: "build" }))

  assert.deepEqual(
    issues.map((issue) => issue.variable),
    ["PAYLOAD_SECRET"]
  )
  assert.match(issues[0].reason, /at least 32 characters/)
})

test("a build still refuses a malformed database URL", () => {
  const issues = issuesOf(() => parseCmsEnv(checkoutEnv({ DATABASE_URL: "mysql://localhost/cms" }), { mode: "build" }))

  assert.deepEqual(
    issues.map((issue) => issue.variable),
    ["DATABASE_URL"]
  )
})

test("a build still refuses a missing database URL", () => {
  const env = checkoutEnv()
  delete env.DATABASE_URL

  const issues = issuesOf(() => parseCmsEnv(env, { mode: "build" }))

  assert.deepEqual(
    issues.map((issue) => issue.variable),
    ["DATABASE_URL"]
  )
  assert.match(issues[0].reason, /required/)
})

test("a build still refuses a missing public origin", () => {
  const env = checkoutEnv()
  delete env.CMS_PUBLIC_URL

  const issues = issuesOf(() => parseCmsEnv(env, { mode: "build" }))

  assert.deepEqual(
    issues.map((issue) => issue.variable),
    ["CMS_PUBLIC_URL"]
  )
  assert.match(issues[0].reason, /required/)
})

test("a build still refuses an http origin that is not loopback", () => {
  const issues = issuesOf(() => parseCmsEnv(checkoutEnv({ CMS_PUBLIC_URL: "http://cms.forma.test" }), { mode: "build" }))

  assert.deepEqual(
    issues.map((issue) => issue.variable),
    ["CMS_PUBLIC_URL"]
  )
  assert.match(issues[0].reason, /only allowed for localhost/)
})

test("a production deployment with a real secret and an https origin parses", () => {
  const env = parseCmsEnv(
    checkoutEnv({
      CMS_PUBLIC_URL: "https://cms.forma.test",
      STOREFRONT_REVALIDATE_URL: "https://www.forma.test",
      REVALIDATE_SECRET: "1f2e3d4c5b6a79880716253443526170",
    })
  )

  assert.equal(env.CMS_PUBLIC_URL, "https://cms.forma.test")
  assert.equal(env.STOREFRONT_REVALIDATE_URL, "https://www.forma.test")
  assert.equal(env.REVALIDATE_SECRET, "1f2e3d4c5b6a79880716253443526170")
})

test("assumeProduction validates a bare shell as a deployment, which NODE_ENV alone would not", () => {
  const env = checkoutEnv({ PAYLOAD_SECRET: "dev-placeholder-secret-not-for-deploy" })
  delete env.NODE_ENV

  // A bare `node` process has no NODE_ENV, so without the switch it looks like
  // development and every placeholder passes — the hole a deployment gate must
  // not have. This is the case that fails if the gate's switch is dropped.
  assert.doesNotThrow(() => parseCmsEnv(env))

  const issues = issuesOf(() => parseCmsEnv(env, { mode: "runtime", assumeProduction: true }))

  assert.deepEqual(
    issues.map((issue) => issue.variable).sort(),
    ["CMS_PUBLIC_URL", "PAYLOAD_SECRET"]
  )
})

test("CMS_ALLOW_INSECURE_ENV=1 still permits a non-deployment production start, and says so", () => {
  const { value: env, messages } = withWarnings(() =>
    parseCmsEnv(
      checkoutEnv({
        PAYLOAD_SECRET: "dev-placeholder-secret-not-for-deploy",
        CMS_ALLOW_INSECURE_ENV: "1",
      })
    )
  )

  assert.equal(env.CMS_PUBLIC_URL, "http://localhost:3001")
  assert.equal(messages.length, 1, "an explicit hatch must never accept a value silently")
  assert.match(messages[0], /PAYLOAD_SECRET/)
  assert.match(messages[0], /CMS_ALLOW_INSECURE_ENV=1/)
})

test("cmsEnv derives the mode from NEXT_PHASE, which is what next build sets", () => {
  const saved = { ...process.env }

  try {
    Object.assign(process.env, checkoutEnv({ PAYLOAD_SECRET: "dev-placeholder-secret-not-for-deploy" }))
    delete process.env.CMS_ALLOW_INSECURE_ENV

    process.env.NEXT_PHASE = "phase-production-build"
    assert.doesNotThrow(() => cmsEnv(), "a build phase must accept the checkout env")

    delete process.env.NEXT_PHASE
    assert.throws(
      () => cmsEnv(),
      (error) => error instanceof CmsEnvValidationError,
      "without a build phase the same env must be refused"
    )
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in saved)) delete process.env[key]
    }
    Object.assign(process.env, saved)
  }
})
