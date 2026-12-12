import {
  failureSignatureInput,
  resolveFailureKeyring,
  signFailureRequest,
  verifyFailureSignature,
} from "../failure-auth"
import { signResultRequest } from "../../media/result-auth"

/**
 * The analysis-failure sink is authenticated by this module alone: no session,
 * no role, no cookie. A mistake here is either a supervisor that cannot report a
 * failure (the verify path is stricter than the sender) or an unauthenticated
 * write that can move a quote's lifecycle. Both directions are pinned here.
 */

const SECRET = "0123456789abcdef0123456789abcdef"
const KEY_ID = "supervisor-2026-12"
const NOW = new Date("2026-12-03T10:00:00.000Z")
const BODY =
  '{"job_id":"6f1a1c0e-5c3b-4b8f-9a6f-2f6a1b0c9d8e","asset_id":"qa_1","spec_revision":1,"failure_code":"timeout"}'

const signed = (
  overrides: { body?: string; now?: Date; keyId?: string; secret?: string } = {},
): Record<string, string> =>
  signFailureRequest({
    keyId: overrides.keyId ?? KEY_ID,
    secret: overrides.secret ?? SECRET,
    body: overrides.body ?? BODY,
    now: overrides.now ?? NOW,
    nonce: "a".repeat(32),
  })

const keyring = () => resolveFailureKeyring({ QUOTE_ANALYSIS_FAILURE_KEYS: `${KEY_ID}=${SECRET}` })

describe("resolveFailureKeyring", () => {
  it("parses one pair and several pairs", () => {
    expect([...keyring().keys()]).toEqual([KEY_ID])
    const two = resolveFailureKeyring({
      QUOTE_ANALYSIS_FAILURE_KEYS: `old=${SECRET},new=${"b".repeat(32)}`,
    })
    expect([...two.keys()]).toEqual(["old", "new"])
  })

  it("fails closed on a missing or placeholder keyring", () => {
    for (const value of [undefined, "", "   ", "replace_me"]) {
      expect(() =>
        resolveFailureKeyring({ QUOTE_ANALYSIS_FAILURE_KEYS: value }),
      ).toThrow(/MEDIA_NOT_CONFIGURED/)
    }
  })

  it("never echoes the secret in a refusal", () => {
    try {
      resolveFailureKeyring({ QUOTE_ANALYSIS_FAILURE_KEYS: `${KEY_ID}=short` })
      throw new Error("expected a refusal")
    } catch (error) {
      expect((error as Error).message).toContain("MEDIA_NOT_CONFIGURED")
      expect((error as Error).message).not.toContain("short")
    }
  })
})

describe("verifyFailureSignature", () => {
  it("accepts a report signed with a known key", () => {
    const decision = verifyFailureSignature({
      keyring: keyring(),
      headers: signed(),
      rawBody: BODY,
      now: NOW,
    })
    expect(decision).toEqual({ ok: true, keyId: KEY_ID, nonce: "a".repeat(32) })
  })

  it("refuses a request with no signature at all", () => {
    expect(
      verifyFailureSignature({ keyring: keyring(), headers: {}, rawBody: BODY, now: NOW }),
    ).toEqual({ ok: false, refusal: "FAILURE_AUTH_MISSING" })
    expect(
      verifyFailureSignature({ keyring: keyring(), headers: signed(), rawBody: undefined, now: NOW }),
    ).toEqual({ ok: false, refusal: "FAILURE_AUTH_MISSING" })
  })

  it("refuses an unknown key before it judges the clock", () => {
    const headers = signed({ keyId: "unknown-key" })
    headers["x-forma-timestamp"] = "1"
    expect(
      verifyFailureSignature({ keyring: keyring(), headers, rawBody: BODY, now: NOW }),
    ).toEqual({ ok: false, refusal: "FAILURE_KEY_UNKNOWN" })
  })

  it("refuses a report outside the clock window", () => {
    const sixMinutesEarlier = new Date(NOW.getTime() - 6 * 60 * 1000)
    expect(
      verifyFailureSignature({
        keyring: keyring(),
        headers: signed({ now: sixMinutesEarlier }),
        rawBody: BODY,
        now: NOW,
      }),
    ).toEqual({ ok: false, refusal: "FAILURE_TIMESTAMP_INVALID" })
  })

  it("refuses a malformed timestamp or nonce", () => {
    const headers = signed()
    headers["x-forma-nonce"] = "not-a-nonce"
    expect(
      verifyFailureSignature({ keyring: keyring(), headers, rawBody: BODY, now: NOW }),
    ).toEqual({ ok: false, refusal: "FAILURE_TIMESTAMP_INVALID" })
  })

  it("refuses a body that changed after signing", () => {
    const headers = signed()
    expect(
      verifyFailureSignature({
        keyring: keyring(),
        headers,
        rawBody: BODY.replace("timeout", "sandbox_exit"),
        now: NOW,
      }),
    ).toEqual({ ok: false, refusal: "FAILURE_SIGNATURE_INVALID" })
  })

  it("refuses a wrong secret and a malformed signature", () => {
    const wrong = signed({ secret: "f".repeat(32) })
    expect(
      verifyFailureSignature({ keyring: keyring(), headers: wrong, rawBody: BODY, now: NOW }),
    ).toEqual({ ok: false, refusal: "FAILURE_SIGNATURE_INVALID" })

    const malformed = signed()
    malformed["x-forma-signature"] = "zz"
    expect(
      verifyFailureSignature({ keyring: keyring(), headers: malformed, rawBody: BODY, now: NOW }),
    ).toEqual({ ok: false, refusal: "FAILURE_SIGNATURE_INVALID" })
  })

  it("does not accept a media-result signature (the prefixes differ)", () => {
    const media = signResultRequest({
      keyId: KEY_ID,
      secret: SECRET,
      body: BODY,
      now: NOW,
      nonce: "a".repeat(32),
    })
    expect(
      verifyFailureSignature({ keyring: keyring(), headers: media, rawBody: BODY, now: NOW }),
    ).toEqual({ ok: false, refusal: "FAILURE_SIGNATURE_INVALID" })
  })

  it("signs a purpose-prefixed, newline-separated string", () => {
    expect(
      failureSignatureInput({
        keyId: KEY_ID,
        timestamp: "1",
        nonce: "a".repeat(32),
        bodySha256: "b".repeat(64),
      }),
    ).toBe(
      ["forma-quote-analysis-failure.v1", KEY_ID, "1", "a".repeat(32), "b".repeat(64)].join("\n"),
    )
  })
})
