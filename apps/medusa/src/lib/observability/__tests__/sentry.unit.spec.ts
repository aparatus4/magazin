import * as Sentry from "@sentry/node"

import { captureLoggedError, initSentry, isSentryConfigured } from "../sentry"

/**
 * The error-monitoring gate (§9.9, §8.7.3 J).
 *
 * What matters here is not that the SDK works — that is Sentry's job — but that
 * a missing or placeholder DSN leaves the process untouched, that a real DSN
 * produces exactly one client, and that the `beforeSend` the client installs is
 * the shared scrubber rather than a local copy.
 */

const VALID_DSN = "https://0123456789abcdef0123456789abcdef@o1.ingest.sentry.io/42"
const PLACEHOLDER_DSN = "https://replace_with_sentry_key@o1.ingest.sentry.io/42"

afterEach(async () => {
  await Sentry.close()
})

describe("isSentryConfigured", () => {
  it("is off without a DSN, on a placeholder, and off on a malformed value", () => {
    expect(isSentryConfigured({})).toBe(false)
    expect(isSentryConfigured({ SENTRY_DSN: "  " })).toBe(false)
    expect(isSentryConfigured({ SENTRY_DSN: PLACEHOLDER_DSN })).toBe(false)
    expect(isSentryConfigured({ SENTRY_DSN: "https://o1.ingest.sentry.io/42" })).toBe(false)
  })

  it("is on for a shaped DSN, including a self-hosted one", () => {
    expect(isSentryConfigured({ SENTRY_DSN: VALID_DSN })).toBe(true)
    expect(
      isSentryConfigured({ SENTRY_DSN: "http://0123456789abcdef@sentry.local:9000/sentry/7" }),
    ).toBe(true)
  })
})

describe("initSentry", () => {
  it("does not create a client when the DSN is absent", () => {
    expect(initSentry({})).toBe(false)
    expect(Sentry.getClient()).toBeUndefined()
  })

  it("installs one client whose beforeSend is the shared scrubber", () => {
    expect(initSentry({ SENTRY_DSN: VALID_DSN, SENTRY_ENVIRONMENT: "staging" })).toBe(true)

    const client = Sentry.getClient()
    expect(client).toBeDefined()
    expect(client?.getOptions().environment).toBe("staging")
    expect(client?.getOptions().tracesSampleRate).toBe(0)

    const beforeSend = client?.getOptions().beforeSend as unknown as (
      event: unknown,
    ) => unknown
    expect(typeof beforeSend).toBe("function")

    const scrubbed = beforeSend({
      message: "boom https://b.example/x?X-Amz-Signature=leak",
      exception: { values: [{ type: "Error", value: "sk_live_51Habcdefgh" }] },
      user: { id: "cus_1" },
      request: { data: { gift_note: "private" } },
    }) as Record<string, unknown>

    const serialised = JSON.stringify(scrubbed)
    expect(serialised).not.toContain("X-Amz-Signature")
    expect(serialised).not.toContain("sk_live_51Habcdefgh")
    // The customer identity and the request body never reach the collector.
    expect(serialised).not.toContain("cus_1")
    expect(serialised).not.toContain("private")
  })

  it("is idempotent: a second call keeps the live client", () => {
    expect(initSentry({ SENTRY_DSN: VALID_DSN })).toBe(true)
    const first = Sentry.getClient()
    expect(initSentry({ SENTRY_DSN: VALID_DSN })).toBe(true)
    expect(Sentry.getClient()).toBe(first)
  })
})

describe("captureLoggedError", () => {
  it("is a no-op with no client, so an unconfigured checkout is untouched", () => {
    expect(() =>
      captureLoggedError({ level: "error", args: ["boom", new Error("boom")] }),
    ).not.toThrow()
    expect(Sentry.getClient()).toBeUndefined()
  })

  it("reports an error line once a client is live, without throwing", () => {
    initSentry({ SENTRY_DSN: VALID_DSN })
    expect(() =>
      captureLoggedError({ level: "error", args: ["Error 500 at /store/x", new Error("boom")] }),
    ).not.toThrow()
    expect(() =>
      captureLoggedError({ level: "panic", args: ["no error object, just a message"] }),
    ).not.toThrow()
  })
})
