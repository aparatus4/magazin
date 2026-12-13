import {
  TURNSTILE_NEW_ACCOUNT_WINDOW_MS,
  TURNSTILE_VERIFY_URL,
  turnstileGate,
  verifyTurnstileToken,
} from "../turnstile"

/**
 * The challenge rule for new accounts (§8.7.3 I). The two ways to get this wrong
 * are both silent: challenging nobody (a bypass that looks like working code) or
 * challenging everybody (a returning customer asked to solve a puzzle for no
 * reason).
 */

const NOW = new Date("2026-12-02T12:00:00.000Z")
const SECRET = "0x4AAAAAAA_turnstile_secret_value"

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

describe("turnstileGate", () => {
  it("is off when no secret is configured, and says why", () => {
    expect(turnstileGate({ secret: undefined, customerCreatedAt: NOW, now: NOW })).toEqual({
      required: false,
      reason: "not_configured",
    })
    expect(turnstileGate({ secret: "   ", customerCreatedAt: NOW, now: NOW }).required).toBe(false)
  })

  it("does not challenge an account that is 24 hours or older", () => {
    const exactlyADay = new Date(NOW.getTime() - TURNSTILE_NEW_ACCOUNT_WINDOW_MS)
    expect(turnstileGate({ secret: SECRET, customerCreatedAt: exactlyADay, now: NOW })).toEqual({
      required: false,
      reason: "account_older_than_window",
    })
  })

  it("challenges an account younger than 24 hours", () => {
    const almostADay = new Date(NOW.getTime() - TURNSTILE_NEW_ACCOUNT_WINDOW_MS + 1)
    expect(turnstileGate({ secret: SECRET, customerCreatedAt: almostADay, now: NOW })).toEqual({
      required: true,
    })
  })

  it("treats an unreadable creation date as new", () => {
    expect(turnstileGate({ secret: SECRET, customerCreatedAt: null, now: NOW })).toEqual({
      required: true,
    })
  })
})

describe("verifyTurnstileToken", () => {
  it("refuses a missing token without calling Cloudflare", async () => {
    let called = false
    const result = await verifyTurnstileToken({
      secret: SECRET,
      token: null,
      fetchImpl: (async () => {
        called = true
        return jsonResponse({ success: true })
      }) as unknown as typeof fetch,
    })
    expect(result).toEqual({ ok: false, code: "TURNSTILE_REQUIRED" })
    expect(called).toBe(false)
  })

  it("posts the secret, the response and the address, and accepts a success", async () => {
    const sent: { url?: string; body?: string } = {}
    const result = await verifyTurnstileToken({
      secret: SECRET,
      token: "token-value",
      remoteIp: "203.0.113.9",
      fetchImpl: (async (url: string, init: RequestInit) => {
        sent.url = String(url)
        sent.body = String(init.body)
        return jsonResponse({ success: true })
      }) as unknown as typeof fetch,
    })

    expect(result).toEqual({ ok: true, skipped: false })
    expect(sent.url).toBe(TURNSTILE_VERIFY_URL)
    const params = new URLSearchParams(sent.body ?? "")
    expect(params.get("secret")).toBe(SECRET)
    expect(params.get("response")).toBe("token-value")
    expect(params.get("remoteip")).toBe("203.0.113.9")
  })

  it("refuses a rejected challenge", async () => {
    const result = await verifyTurnstileToken({
      secret: SECRET,
      token: "bad",
      fetchImpl: (async () =>
        jsonResponse({ success: false, "error-codes": ["invalid-input-response"] })) as unknown as typeof fetch,
    })
    expect(result).toEqual({ ok: false, code: "TURNSTILE_FAILED" })
  })

  it("fails closed when Cloudflare answers an error or is unreachable", async () => {
    const serverError = await verifyTurnstileToken({
      secret: SECRET,
      token: "t",
      fetchImpl: (async () => jsonResponse({ success: true }, 500)) as unknown as typeof fetch,
    })
    expect(serverError).toEqual({ ok: false, code: "TURNSTILE_UNAVAILABLE" })

    const thrown = await verifyTurnstileToken({
      secret: SECRET,
      token: "t",
      fetchImpl: (async () => {
        throw new TypeError("fetch failed")
      }) as unknown as typeof fetch,
    })
    expect(thrown).toEqual({ ok: false, code: "TURNSTILE_UNAVAILABLE" })

    const garbage = await verifyTurnstileToken({
      secret: SECRET,
      token: "t",
      fetchImpl: (async () => new Response("not json", { status: 200 })) as unknown as typeof fetch,
    })
    expect(garbage).toEqual({ ok: false, code: "TURNSTILE_UNAVAILABLE" })
  })
})
