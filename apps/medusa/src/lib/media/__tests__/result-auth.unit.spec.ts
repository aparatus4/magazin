import {
  computeResultSignature,
  parseResultKeyring,
  resultSignatureInput,
  sha256Hex,
  signResultRequest,
  verifyResultSignature,
} from "../result-auth"

/**
 * The worker's result sink is authenticated by this module alone: no session, no
 * role, no cookie. A mistake here is either a pipeline that cannot deliver (the
 * keyring is stricter than the sender) or an unauthenticated write that can
 * settle a customer's photograph (too loose). Both directions are pinned here.
 */

const SECRET = "0123456789abcdef0123456789abcdef"
const KEY_ID = "worker-2026-12"
const NOW = new Date("2026-12-02T10:00:00.000Z")
const BODY = '{"schema_version":1,"result":"rejected","reason":"E_INFECTED"}'

const signed = (overrides: { body?: string; now?: Date; keyId?: string; secret?: string } = {}) =>
  signResultRequest({
    keyId: overrides.keyId ?? KEY_ID,
    secret: overrides.secret ?? SECRET,
    body: overrides.body ?? BODY,
    now: overrides.now ?? NOW,
    nonce: "a".repeat(32),
  })

const keyring = () => parseResultKeyring(`${KEY_ID}=${SECRET}`).keyring

describe("parseResultKeyring", () => {
  it("parses one pair and several pairs", () => {
    expect([...parseResultKeyring(`${KEY_ID}=${SECRET}`).keyring.keys()]).toEqual([KEY_ID])
    const two = parseResultKeyring(`old=${SECRET},new=${"b".repeat(32)}`)
    expect(two.issues).toEqual([])
    expect([...two.keyring.keys()]).toEqual(["old", "new"])
  })

  it("names the rule and never the value", () => {
    const cases = [
      "no-separator",
      "bad id=0123456789abcdef0123456789abcdef",
      "k=short",
      `k=${"x".repeat(40)} ${"y".repeat(40)}`,
      `${KEY_ID}=${SECRET},${KEY_ID}=${SECRET}`,
    ]
    for (const raw of cases) {
      const { issues } = parseResultKeyring(raw)
      expect(issues.length).toBeGreaterThan(0)
      expect(issues.join(" ")).not.toContain(SECRET)
      expect(issues.join(" ")).not.toContain("short")
    }
  })

  it("treats an empty value as an empty keyring", () => {
    expect(parseResultKeyring(undefined).keyring.size).toBe(0)
    expect(parseResultKeyring("  ").keyring.size).toBe(0)
  })
})

describe("verifyResultSignature", () => {
  it("accepts the request its own signer produced", () => {
    const headers = signed()
    expect(
      verifyResultSignature({ keyring: keyring(), headers, rawBody: BODY, now: NOW })
    ).toEqual({ ok: true, keyId: KEY_ID, nonce: "a".repeat(32) })
  })

  it("refuses a missing header set without naming which part", () => {
    const headers = signed()
    for (const name of ["x-forma-key-id", "x-forma-timestamp", "x-forma-nonce", "x-forma-signature"]) {
      const partial = { ...headers, [name]: undefined }
      expect(verifyResultSignature({ keyring: keyring(), headers: partial, rawBody: BODY, now: NOW }))
        .toEqual({ ok: false, refusal: "RESULT_AUTH_MISSING" })
    }
    expect(verifyResultSignature({ keyring: keyring(), headers: signed(), rawBody: undefined, now: NOW }))
      .toEqual({ ok: false, refusal: "RESULT_AUTH_MISSING" })
  })

  it("refuses an unknown key id before it looks at the clock", () => {
    const headers = signed({ keyId: "someone-else" })
    expect(verifyResultSignature({ keyring: keyring(), headers, rawBody: BODY, now: NOW }))
      .toEqual({ ok: false, refusal: "RESULT_KEY_UNKNOWN" })
  })

  it("bounds the clock in both directions", () => {
    const headers = signed()
    const late = new Date(NOW.getTime() + 5 * 60 * 1000 + 1000)
    const early = new Date(NOW.getTime() - 5 * 60 * 1000 - 1000)
    expect(verifyResultSignature({ keyring: keyring(), headers, rawBody: BODY, now: late }).ok).toBe(false)
    expect(verifyResultSignature({ keyring: keyring(), headers, rawBody: BODY, now: early }).ok).toBe(false)
    const inside = new Date(NOW.getTime() + 4 * 60 * 1000)
    expect(verifyResultSignature({ keyring: keyring(), headers, rawBody: BODY, now: inside }).ok).toBe(true)

    // An empty header is "missing", not "old": presence is checked first.
    expect(
      verifyResultSignature({
        keyring: keyring(),
        headers: { ...headers, "x-forma-timestamp": "" },
        rawBody: BODY,
        now: NOW,
      })
    ).toEqual({ ok: false, refusal: "RESULT_AUTH_MISSING" })

    for (const timestamp of ["abc", "1e5", "-1"]) {
      expect(
        verifyResultSignature({
          keyring: keyring(),
          headers: { ...headers, "x-forma-timestamp": timestamp },
          rawBody: BODY,
          now: NOW,
        })
      ).toEqual({ ok: false, refusal: "RESULT_TIMESTAMP_INVALID" })
    }
  })

  it("binds the signature to the exact bytes", () => {
    const headers = signed()
    expect(
      verifyResultSignature({ keyring: keyring(), headers, rawBody: `${BODY} `, now: NOW })
    ).toEqual({ ok: false, refusal: "RESULT_SIGNATURE_INVALID" })
  })

  it("refuses the wrong secret and a malformed signature", () => {
    const headers = signed({ secret: "b".repeat(32) })
    expect(verifyResultSignature({ keyring: keyring(), headers, rawBody: BODY, now: NOW }))
      .toEqual({ ok: false, refusal: "RESULT_SIGNATURE_INVALID" })
    expect(
      verifyResultSignature({
        keyring: keyring(),
        headers: { ...headers, "x-forma-signature": "not-hex" },
        rawBody: BODY,
        now: NOW,
      })
    ).toEqual({ ok: false, refusal: "RESULT_SIGNATURE_INVALID" })
  })

  it("signs a purpose-prefixed, newline-joined string", () => {
    const digest = sha256Hex(BODY)
    expect(
      resultSignatureInput({
        keyId: KEY_ID,
        timestamp: "1",
        nonce: "a".repeat(32),
        bodySha256: digest,
      })
    ).toBe(`forma-media-result.v1\n${KEY_ID}\n1\n${"a".repeat(32)}\n${digest}`)
    expect(computeResultSignature(SECRET, "x")).toMatch(/^[a-f0-9]{64}$/)
  })
})
