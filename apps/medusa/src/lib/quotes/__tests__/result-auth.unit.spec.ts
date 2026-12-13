import { createHash, createHmac } from "node:crypto"

import { QUOTE_FAILURE_SIGNATURE_PREFIX, QUOTE_RESULT_SIGNATURE_PREFIX } from "@forma/contracts/quote"

import {
  analysisResultSignatureInput,
  resolveAnalysisResultKeyring,
  resolveParserVersions,
  signAnalysisResultRequest,
  verifyAnalysisResultSignature,
} from "../result-auth"
import { signFailureRequest } from "../failure-auth"

/**
 * The analysis-result sink's authentication (§9.7 item 2590).
 *
 * A mistake here is either a supervisor that cannot deliver a result (the
 * verify path is stricter than the sender) or an unauthenticated write that can
 * move a quote through `processing` to a terminal state. Both directions are
 * pinned here, and so is the property D-51 established for the failure report:
 * a credential for one purpose must not satisfy another route.
 */

const SECRET = "0123456789abcdef0123456789abcdef"
const KEY_ID = "mesh-2026-12"
const NOW = new Date("2026-12-03T10:00:00.000Z")
const BODY =
  '{"schema_version":1,"job_id":"6f1a1c0e-5c3b-4b8f-9a6f-2f6a1b0c9d8e","asset_id":"qa_1","spec_revision":1,"input_sha256":"' +
  "a".repeat(64) +
  '","parser_version":"1.0.0","result":"rejected","reason":"E_MAGIC"}'

const keyring = new Map([[KEY_ID, SECRET]])

const headers = (overrides: Record<string, string | undefined> = {}) => ({
  ...signAnalysisResultRequest({ keyId: KEY_ID, secret: SECRET, body: BODY, now: NOW }),
  ...overrides,
})

const decide = (bag: Record<string, string | string[] | undefined>, body = BODY) =>
  verifyAnalysisResultSignature({ keyring, headers: bag, rawBody: body, now: NOW })

describe("resolveAnalysisResultKeyring", () => {
  it("fails closed without a keyring, and never echoes a value", () => {
    for (const source of [{}, { QUOTE_ANALYSIS_RESULT_KEYS: "" }, { QUOTE_ANALYSIS_RESULT_KEYS: "replace_me=secret" }]) {
      expect(() => resolveAnalysisResultKeyring(source)).toThrow(/MEDIA_NOT_CONFIGURED/)
    }
  })

  it("parses a rotating pair and refuses a malformed entry", () => {
    const ring = resolveAnalysisResultKeyring({
      QUOTE_ANALYSIS_RESULT_KEYS: `old=${"o".repeat(32)},new=${"n".repeat(32)}`,
    })
    expect(ring.size).toBe(2)
    expect(ring.get("new")).toBe("n".repeat(32))

    expect(() => resolveAnalysisResultKeyring({ QUOTE_ANALYSIS_RESULT_KEYS: "kid=short" })).toThrow(
      /MEDIA_NOT_CONFIGURED/,
    )
  })
})

describe("resolveParserVersions", () => {
  it("fails closed when the allowlist is missing or malformed", () => {
    for (const source of [
      {},
      { QUOTE_PARSER_VERSIONS: "" },
      { QUOTE_PARSER_VERSIONS: "replace_me" },
      { QUOTE_PARSER_VERSIONS: "v1" },
      { QUOTE_PARSER_VERSIONS: "1.0,1.0.0" },
    ]) {
      expect(() => resolveParserVersions(source)).toThrow(/MEDIA_NOT_CONFIGURED/)
    }
  })

  it("tolerates a trailing comma, which an operator will type", () => {
    expect([...resolveParserVersions({ QUOTE_PARSER_VERSIONS: "1.0.0," })]).toEqual(["1.0.0"])
  })

  it("accepts a list with spaces", () => {
    const versions = resolveParserVersions({ QUOTE_PARSER_VERSIONS: "1.0.0, 1.0.1" })
    expect(versions.has("1.0.0")).toBe(true)
    expect(versions.has("1.0.1")).toBe(true)
    expect(versions.has("1.0.2")).toBe(false)
  })
})

describe("verifyAnalysisResultSignature", () => {
  it("accepts what the worker signs and returns the nonce", () => {
    const signed = headers()
    const decision = decide(signed)
    expect(decision.ok).toBe(true)
    if (decision.ok) expect(decision.nonce).toBe(signed["x-forma-nonce"])

    // The signed string is the result purpose, over the body's digest.
    const expected = createHmac("sha256", SECRET)
      .update(
        analysisResultSignatureInput({
          keyId: KEY_ID,
          timestamp: String(NOW.getTime()),
          nonce: signed["x-forma-nonce"]!,
          bodySha256: createHash("sha256").update(BODY).digest("hex"),
        }),
      )
      .digest("hex")
    expect(signed["x-forma-signature"]).toBe(expected)
  })

  it("refuses a missing header, an unknown key and a stale clock", () => {
    const full = headers()
    for (const name of ["x-forma-key-id", "x-forma-timestamp", "x-forma-nonce", "x-forma-signature"]) {
      const bag = { ...full } as Record<string, string | undefined>
      delete bag[name]
      const decision = decide(bag)
      expect(decision.ok).toBe(false)
      if (!decision.ok) expect(decision.refusal).toBe("RESULT_AUTH_MISSING")
    }

    const unknown = decide(headers({ "x-forma-key-id": "nope" }))
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.refusal).toBe("RESULT_KEY_UNKNOWN")

    const stale = verifyAnalysisResultSignature({
      keyring,
      headers: headers({ "x-forma-timestamp": String(NOW.getTime() - 6 * 60 * 1000) }),
      rawBody: BODY,
      now: NOW,
    })
    expect(stale.ok).toBe(false)
    if (!stale.ok) expect(stale.refusal).toBe("RESULT_TIMESTAMP_INVALID")
  })

  it("refuses a tampered body and a wrong secret", () => {
    for (const body of [`${BODY} `, BODY.replace("E_MAGIC", "E_SIZE"), "{}"]) {
      const decision = decide(headers(), body)
      expect(decision.ok).toBe(false)
      if (!decision.ok) expect(decision.refusal).toBe("RESULT_SIGNATURE_INVALID")
    }

    const wrongSecret = decide(
      headers({
        "x-forma-signature": signAnalysisResultRequest({
          keyId: KEY_ID,
          secret: "f".repeat(48),
          body: BODY,
          now: NOW,
        })["x-forma-signature"],
      }),
    )
    expect(wrongSecret.ok).toBe(false)
    if (!wrongSecret.ok) expect(wrongSecret.refusal).toBe("RESULT_SIGNATURE_INVALID")
  })

  it("a failure-report credential cannot deliver a result", () => {
    // Same key, same secret, wrong purpose: the signature covers the prefix, so
    // a valid failure report is refused here.
    expect(QUOTE_FAILURE_SIGNATURE_PREFIX).not.toBe(QUOTE_RESULT_SIGNATURE_PREFIX)
    const decision = decide(signFailureRequest({ keyId: KEY_ID, secret: SECRET, body: BODY, now: NOW }))
    expect(decision.ok).toBe(false)
    if (!decision.ok) expect(decision.refusal).toBe("RESULT_SIGNATURE_INVALID")
  })
})
