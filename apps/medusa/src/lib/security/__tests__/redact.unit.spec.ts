import type { Logger } from "@medusajs/framework/types"

import {
  REDACTED,
  REDACTED_EMAIL,
  createRedactingLogger,
  redactLogText,
  redactLogValue,
} from "../redact"

/**
 * The log filter (§8.7.3 J). These cases are the ones an incident review would
 * ask about: a presigned URL in a message, an auth header echoed by a provider
 * error, a Stripe secret in a stack trace, an address in a purchase log.
 */

describe("redactLogText", () => {
  it("removes a whole presigned URL, signature and all", () => {
    const line =
      "put failed for https://bucket.example/v1/commissions/com_1/abc/def.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIA-X%2F20261202&X-Amz-Signature=deadbeef&X-Amz-Expires=900 ok"
    const scrubbed = redactLogText(line)
    expect(scrubbed).not.toContain("X-Amz-Signature")
    expect(scrubbed).not.toContain("deadbeef")
    expect(scrubbed).not.toContain("AKIA-X")
    expect(scrubbed).toContain(REDACTED)
    expect(scrubbed.startsWith("put failed for ")).toBe(true)
  })

  it("redacts a bare signature parameter and a bearer token", () => {
    expect(redactLogText("X-Amz-Signature=abc123)")).not.toContain("abc123")
    const header = "authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig"
    expect(redactLogText(header)).not.toContain("eyJhbGciOiJIUzI1NiJ9")
    expect(redactLogText(header)).toContain(REDACTED)
  })

  it("redacts named secrets in query strings and JSON fragments", () => {
    expect(redactLogText("?client_secret=pi_123_secret_456&x=1")).toBe(
      `?client_secret=${REDACTED}&x=1`
    )
    expect(redactLogText('{"client_secret":"pi_123_secret_456"}')).toBe(
      `{"client_secret":"${REDACTED}"}`
    )
    expect(redactLogText("upload_token=abcDEF123")).toBe(`upload_token=${REDACTED}`)
    // The word "token" inside another identifier is not a secret.
    expect(redactLogText("x-amz-meta-intent value")).toBe("x-amz-meta-intent value")
  })

  it("redacts provider key shapes wherever they appear", () => {
    for (const key of [
      "sk_test_51Habcdefghijklmnop",
      "sk_live_51Habcdefghijklmnop",
      "whsec_abcdefghijklmnop",
      "re_abcdefghijklmnop",
    ]) {
      expect(redactLogText(`key ${key} rejected`)).not.toContain(key)
      expect(redactLogText(`key ${key} rejected`)).toContain(REDACTED)
    }
  })

  it("removes an email address", () => {
    expect(redactLogText("notified customer@example.com about order")).toBe(
      `notified ${REDACTED_EMAIL} about order`
    )
  })

  it("leaves ordinary log text alone", () => {
    const line = "commission 01M8QXKC1KQDG8P61DEV39A8XX moved review→quote_sent in 42 ms"
    expect(redactLogText(line)).toBe(line)
  })
})

describe("redactLogValue", () => {
  it("keeps an error's name and scrubs its message", () => {
    const error = new Error("upload failed: https://b.example/x?X-Amz-Signature=leak")
    const scrubbed = redactLogValue(error) as Error
    expect(scrubbed).toBeInstanceOf(Error)
    expect(scrubbed.name).toBe("Error")
    expect(scrubbed.message).not.toContain("leak")
    expect(scrubbed.stack).toBeUndefined()
  })

  it("passes non-strings through", () => {
    expect(redactLogValue(42)).toBe(42)
    expect(redactLogValue(null)).toBe(null)
    const object = { commission_id: "com_1" }
    expect(redactLogValue(object)).toBe(object)
  })
})

describe("createRedactingLogger", () => {
  const recording = () => {
    const lines: string[] = []
    const base = {
      panic: (data: unknown) => lines.push(String(data)),
      shouldLog: () => true,
      setLogLevel: () => {},
      unsetLogLevel: () => {},
      activity: (message: string) => {
        lines.push(message)
        return "activity-1"
      },
      progress: (activityId: string, message: string) => lines.push(`${activityId} ${message}`),
      error: (messageOrError: string | Error) => lines.push(String(messageOrError)),
      failure: (activityId: string, message: string) => lines.push(`${activityId} ${message}`),
      success: (activityId: string, message: string) => {
        lines.push(`${activityId} ${message}`)
        return { ok: true }
      },
      silly: (message: string) => lines.push(message),
      debug: (message: string) => lines.push(message),
      verbose: (message: string) => lines.push(message),
      http: (message: string) => lines.push(message),
      info: (message: string) => lines.push(message),
      warn: (message: string) => lines.push(message),
      log: (...args: unknown[]) => lines.push(args.map(String).join(" ")),
    }
    return { base: base as unknown as Logger, lines }
  }

  it("scrubs every method's arguments and keeps return values", () => {
    const { base, lines } = recording()
    const logger = createRedactingLogger(base)

    logger.info("GET /store/x?client_secret=abc123")
    logger.warn("authorization: Bearer abcdefghijklmnop")
    logger.log("customer", "someone@example.com")
    logger.http("sk_test_51Habcdefghijklmnop")

    expect(logger.shouldLog("info")).toBe(true)
    expect(logger.activity("started https://x.example/?X-Amz-Signature=z")).toBe("activity-1")
    expect(logger.success("activity-1", "done")).toEqual({ ok: true })

    const joined = lines.join("\n")
    expect(joined).not.toContain("abc123")
    expect(joined).not.toContain("abcdefghijklmnop")
    expect(joined).not.toContain("someone@example.com")
    expect(joined).not.toContain("sk_test_51H")
    expect(joined).toContain(REDACTED)
  })

  it("forwards error and panic lines to the reporter, with the original stack", () => {
    const { base } = recording()
    const seen: Array<{ level: string; args: unknown[] }> = []
    const logger = createRedactingLogger(base, {
      onError: (entry) => seen.push(entry),
    })

    const error = new Error("upload failed: https://b.example/x?X-Amz-Signature=leak")
    logger.error("Error 500 at /store/custom/quotes", error)
    logger.panic("panic text")

    expect(seen).toHaveLength(2)
    expect(seen[0].level).toBe("error")
    // The report keeps the stack — `beforeSend` is what scrubs it — while the
    // log line itself does not.
    const forwarded = seen[0].args[1] as Error
    expect(forwarded).toBe(error)
    expect(typeof forwarded.stack).toBe("string")
  })

  it("does not report a non-error line, and survives a reporter that throws", () => {
    const { base, lines } = recording()
    const seen: string[] = []
    const logger = createRedactingLogger(base, {
      onError: (entry) => {
        seen.push(entry.level)
        throw new Error("reporter down")
      },
    })

    logger.info("all good")
    expect(seen).toHaveLength(0)

    expect(() => logger.error("boom")).not.toThrow()
    expect(seen).toEqual(["error"])
    // The line still reached the real logger.
    expect(lines.join("\n")).toContain("boom")
  })
})
