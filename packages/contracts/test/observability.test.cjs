/**
 * The observability primitives (§8.7.3 J, §9.9): one redaction list behind the
 * Medusa logger, the storefront's log lines and both Sentry `beforeSend` hooks,
 * plus the DSN rule that stops a placeholder project from looking configured.
 *
 * These are the cases an incident review would ask about — a presigned URL in a
 * message, a Stripe secret in an exception value, an authorization header in a
 * breadcrumb — because each one is in free text, where a field-based redact list
 * cannot reach it.
 *
 * Run against the built output (`pnpm --filter @forma/contracts test` builds
 * first) so the package is exercised exactly as the apps consume it.
 */
const assert = require("node:assert/strict")
const { test, describe } = require("node:test")

const {
  REDACTED,
  REDACTED_EMAIL,
  redactLogText,
  redactLogValue,
  scrubSentryEvent,
  sentryDsnProblem,
} = require("../dist/observability.js")

describe("redactLogText", () => {
  test("removes a whole presigned URL, signature and all", () => {
    const line =
      "put failed for https://bucket.example/v1/commissions/com_1/abc/def.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIA-X%2F20261202&X-Amz-Signature=deadbeef&X-Amz-Expires=900 ok"
    const scrubbed = redactLogText(line)

    assert.equal(scrubbed.includes("X-Amz-Signature"), false)
    assert.equal(scrubbed.includes("deadbeef"), false)
    assert.equal(scrubbed.includes("AKIA-X"), false)
    assert.match(scrubbed, /\[redacted\]/)
    assert.equal(scrubbed.startsWith("put failed for "), true)
  })

  test("redacts a bare signature parameter, a bearer token and a cookie", () => {
    assert.equal(redactLogText("X-Amz-Signature=abc123").includes("abc123"), false)

    const header = "authorization: Bearer eyJhbGciOiJIUzI1NiJ9.sig"
    assert.equal(redactLogText(header).includes("eyJhbGciOiJIUzI1NiJ9"), false)
    assert.match(redactLogText(header), /\[redacted\]/)

    assert.equal(redactLogText("cookie: forma_session=abc123").includes("abc123"), false)
  })

  test("redacts named secrets in query strings and JSON fragments", () => {
    assert.equal(
      redactLogText("?client_secret=pi_123_secret_456&x=1"),
      `?client_secret=${REDACTED}&x=1`,
    )
    assert.equal(
      redactLogText('{"client_secret":"pi_123_secret_456"}'),
      `{"client_secret":"${REDACTED}"}`,
    )
    assert.equal(redactLogText("upload_token=abcDEF123"), `upload_token=${REDACTED}`)
    // The word "token" inside another identifier is not a secret.
    assert.equal(redactLogText("x-amz-meta-intent value"), "x-amz-meta-intent value")
  })

  test("redacts provider key shapes wherever they appear", () => {
    for (const key of [
      "sk_test_51Habcdefgh",
      "sk_live_51Habcdefgh",
      "whsec_abcdefghijklmnop",
      "re_abcdefghijklmnop",
    ]) {
      const scrubbed = redactLogText(`key ${key} rejected`)
      assert.equal(scrubbed.includes(key), false)
      assert.match(scrubbed, /\[redacted\]/)
    }
  })

  test("removes an email address and leaves ordinary text alone", () => {
    assert.equal(
      redactLogText("notified customer@example.com about order"),
      `notified ${REDACTED_EMAIL} about order`,
    )
    const line = "commission 01M8QXKC1KQDG8P61DEV39A8XX moved review→quote_sent in 42 ms"
    assert.equal(redactLogText(line), line)
  })
})

describe("redactLogValue", () => {
  test("keeps an error's name and scrubs its message and stack", () => {
    const error = new Error("upload failed: https://b.example/x?X-Amz-Signature=leak")
    const scrubbed = redactLogValue(error)

    assert.ok(scrubbed instanceof Error)
    assert.equal(scrubbed.name, "Error")
    assert.equal(scrubbed.message.includes("leak"), false)
    assert.equal(scrubbed.stack, undefined)
  })

  test("passes non-strings through", () => {
    assert.equal(redactLogValue(42), 42)
    assert.equal(redactLogValue(null), null)
    const object = { commission_id: "com_1" }
    assert.equal(redactLogValue(object), object)
  })
})

describe("scrubSentryEvent", () => {
  test("scrubs every free-text field an event carries", () => {
    const event = {
      message: "checkout failed for https://bucket.example/x?X-Amz-Signature=leak",
      exception: {
        values: [
          {
            type: "Error",
            value: "stripe says sk_live_51Habcdefgh is invalid",
            stacktrace: { frames: [{ filename: "/app/route.ts", context_line: "pay(buyer@example.com)" }] },
          },
        ],
      },
      breadcrumbs: [
        { message: "fetch authorization: Bearer abcDEF123456", data: { url: "https://x.example/?X-Amz-Signature=q" } },
      ],
      request: {
        url: "https://forma.example/ro/checkout",
        query_string: "client_secret=pi_123_secret_456&x=1",
        headers: { authorization: "opaque-session-value", "user-agent": "Mozilla/5.0" },
        cookies: { forma_session: "abc123" },
        data: { gift_note: "for my mother", email: "buyer@example.com" },
      },
      user: { id: "cus_123", email: "buyer@example.com", ip_address: "203.0.113.9" },
      extra: { note: "retry with sk_test_51Habcdefgh" },
    }

    const scrubbed = scrubSentryEvent(event)
    const serialised = JSON.stringify(scrubbed)

    assert.equal(serialised.includes("X-Amz-Signature"), false)
    assert.equal(serialised.includes("deadbeef"), false)
    assert.equal(serialised.includes("sk_live_51Habcdefgh"), false)
    assert.equal(serialised.includes("sk_test_51Habcdefgh"), false)
    assert.equal(serialised.includes("buyer@example.com"), false)
    assert.equal(serialised.includes("abcDEF123456"), false)
    assert.equal(serialised.includes("opaque-session-value"), false)
    assert.equal(serialised.includes("abc123"), false)
    assert.equal(serialised.includes("for my mother"), false)
    assert.equal(serialised.includes("203.0.113.9"), false)

    // The useful context survives.
    assert.equal(scrubbed.request.url, "https://forma.example/ro/checkout")
    assert.equal(scrubbed.request.headers["user-agent"], "Mozilla/5.0")
    assert.equal(scrubbed.exception.values[0].type, "Error")
    assert.equal(scrubbed.request.query_string, `client_secret=${REDACTED}&x=1`)
  })

  test("drops the visitor identity and the request body, not just their strings", () => {
    const scrubbed = scrubSentryEvent({
      user: { id: "cus_123" },
      request: { data: { gift_note: "something private" } },
      level: "error",
    })

    assert.equal(scrubbed.user, REDACTED)
    assert.equal(scrubbed.request.data, undefined)
    assert.equal(scrubbed.level, "error")
  })

  test("does not mutate the event it was given", () => {
    const event = { message: "key sk_live_51Habcdefgh leaked" }
    scrubSentryEvent(event)
    assert.equal(event.message, "key sk_live_51Habcdefgh leaked")
  })

  test("bounds recursion so a pathological event cannot stall beforeSend", () => {
    let deep = "sk_live_51Habcdefgh"
    for (let index = 0; index < 20; index += 1) deep = { nested: deep }

    const serialised = JSON.stringify(scrubSentryEvent({ extra: deep }))
    assert.equal(serialised.includes("sk_live_51Habcdefgh"), false)
  })

  test("leaves primitives and null alone", () => {
    assert.equal(scrubSentryEvent(null), null)
    assert.equal(scrubSentryEvent(7), 7)
    assert.equal(scrubSentryEvent("plain"), "plain")
  })
})

describe("sentryDsnProblem", () => {
  test("accepts a SaaS DSN and a self-hosted DSN with a path", () => {
    assert.equal(sentryDsnProblem("https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42"), null)
    assert.equal(sentryDsnProblem("http://0123456789abcdef0123456789abcdef@sentry.local:9000/sentry/7"), null)
  })

  test("names a missing or placeholder value", () => {
    assert.equal(sentryDsnProblem(undefined), "missing")
    assert.equal(sentryDsnProblem("   "), "missing")
    assert.equal(sentryDsnProblem("https://replace_me@example.com/1"), "placeholder")
    assert.equal(
      sentryDsnProblem("https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/replace_me"),
      "placeholder",
    )
  })

  test("refuses a shape the SDK would accept and then drop", () => {
    // A project URL, not a DSN: no public key.
    assert.equal(sentryDsnProblem("https://o1.ingest.sentry.io/42"), "shape")
    // Non-numeric project id (a manually typed tail).
    assert.equal(sentryDsnProblem("https://0123456789abcdef@o1.ingest.sentry.io/project"), "shape")
    // A truncated public key.
    assert.equal(sentryDsnProblem("https://abc@o1.ingest.sentry.io/42"), "shape")
    // Query strings and fragments are not part of a DSN.
    assert.equal(sentryDsnProblem("https://0123456789abcdef@o1.ingest.sentry.io/42?x=1"), "shape")
  })

  test("requires https only when the deployment asks for it", () => {
    const local = "http://0123456789abcdef0123456789abcdef@sentry.local:9000/sentry/7"
    assert.equal(sentryDsnProblem(local), null)
    assert.equal(sentryDsnProblem(local, { requireHttps: true }), "insecure")
  })
})
