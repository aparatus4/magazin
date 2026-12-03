import assert from "node:assert/strict"
import { createHash, createHmac } from "node:crypto"
import { test } from "node:test"

import {
  QUOTE_FAILURE_SIGNATURE_PREFIX,
  QUOTE_RESULT_SIGNATURE_PREFIX,
  RESULT_HEADERS,
  RESULT_SIGNATURE_PREFIX,
  ResultDeliveryError,
  createQuoteFailureClient,
  createQuoteResultClient,
  createResultClient,
  signResultBody,
  signatureInput,
} from "../src/result-client.ts"

/**
 * The producer half of the worker's result sink.
 *
 * These cases exist because the route can only be as strict as the request the
 * worker actually builds: a body that is not the bytes signed, a nonce reused
 * across a retry, or a 409 treated as failure would each break the pipeline in a
 * way the Medusa-side tests cannot see.
 */

const KEY_ID = "worker-test"
const SECRET = "0123456789abcdef0123456789abcdef"

const RESULT = {
  schema_version: 1,
  result: "normalized",
  job_id: "0f7f6a5e-6f5f-4a7f-8e2b-6f9f0c1d2e3f",
  asset_id: "asset_01M8QXKC1KQDG8P61DEV39A8XX",
  kind: "source_photo",
  input_sha256: "a".repeat(64),
  normalizer_version: "1.0.0",
  scan: "clean",
  source: { format: "png", width: 800, height: 600, bytes: 12345 },
  preview: {
    format: "webp",
    width: 800,
    height: 600,
    bytes: 4321,
    sha256: "b".repeat(64),
  },
  exif_stripped: true,
  normalized_at: "2026-12-02T10:00:00.000Z",
  preview_key: null,
}

function response(status, body, headers = { "content-type": "application/json" }) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers })
}

test("the signed string is the newline-joined prefix and digest", () => {
  const body = '{"a":1}'
  const digest = createHash("sha256").update(body).digest("hex")
  assert.equal(
    signatureInput({
      keyId: "k",
      timestamp: "1700000000000",
      nonce: "c".repeat(32),
      bodySha256: digest,
    }),
    [RESULT_SIGNATURE_PREFIX, "k", "1700000000000", "c".repeat(32), digest].join("\n")
  )

  const expected = createHmac("sha256", SECRET)
    .update([RESULT_SIGNATURE_PREFIX, "k", "1700000000000", "c".repeat(32), digest].join("\n"))
    .digest("hex")
  assert.equal(
    signResultBody({
      keyId: "k",
      secret: SECRET,
      body,
      timestamp: "1700000000000",
      nonce: "c".repeat(32),
    }),
    expected
  )
})

test("a delivery posts the exact bytes it signed, with a fresh timestamp", async () => {
  const calls = []
  const client = createResultClient(
    { url: "https://api.forma.test/internal/custom/media/results", keyId: KEY_ID, secret: SECRET },
    {
      now: () => new Date("2026-12-02T10:00:00.000Z"),
      nonce: () => "d".repeat(32),
      fetchImpl: async (url, init) => {
        calls.push({ url, init })
        return response(200, { asset_id: RESULT.asset_id, state: "available" })
      },
    }
  )

  const outcome = await client.deliver(RESULT)
  assert.equal(outcome.status, 200)
  assert.equal(outcome.replayed, false)
  assert.equal(calls.length, 1)

  const init = calls[0].init
  assert.equal(init.method, "POST")
  assert.equal(init.body, JSON.stringify(RESULT))
  assert.equal(init.headers[RESULT_HEADERS.keyId], KEY_ID)
  assert.equal(init.headers[RESULT_HEADERS.timestamp], "1796205600000")
  assert.equal(init.headers[RESULT_HEADERS.nonce], "d".repeat(32))
  assert.equal(
    init.headers[RESULT_HEADERS.signature],
    signResultBody({
      keyId: KEY_ID,
      secret: SECRET,
      body: init.body,
      timestamp: "1796205600000",
      nonce: "d".repeat(32),
    })
  )
  // The secret never travels.
  assert.ok(!JSON.stringify(init.headers).includes(SECRET))
})

test("409 RESULT_REPLAYED is success — an earlier attempt landed", async () => {
  const client = createResultClient(
    { url: "https://api.forma.test/r", keyId: KEY_ID, secret: SECRET },
    {
      fetchImpl: async () => response(409, { type: "conflict", code: "RESULT_REPLAYED" }),
    }
  )

  const outcome = await client.deliver(RESULT)
  assert.equal(outcome.replayed, true)
  assert.equal(outcome.status, 409)
})

test("a 4xx refusal is final and is not retried", async () => {
  let attempts = 0
  const client = createResultClient(
    { url: "https://api.forma.test/r", keyId: KEY_ID, secret: SECRET },
    {
      sleep: async () => {},
      fetchImpl: async () => {
        attempts += 1
        return response(401, { type: "unauthorized", code: "RESULT_SIGNATURE_INVALID" })
      },
    }
  )

  await assert.rejects(
    () => client.deliver(RESULT),
    (error) => {
      assert.ok(error instanceof ResultDeliveryError)
      assert.equal(error.code, "RESULT_SIGNATURE_INVALID")
      assert.equal(error.status, 401)
      assert.equal(error.retryable, false)
      return true
    }
  )
  assert.equal(attempts, 1)
})

test("a 5xx is retried with a new nonce, then surfaces the last code", async () => {
  const nonces = []
  const client = createResultClient(
    { url: "https://api.forma.test/r", keyId: KEY_ID, secret: SECRET },
    {
      sleep: async () => {},
      nonce: () => {
        const value = String(nonces.length + 1).padStart(32, "0")
        nonces.push(value)
        return value
      },
      fetchImpl: async () => response(503, { type: "service_unavailable", code: "MEDIA_NOT_CONFIGURED" }),
    }
  )

  await assert.rejects(
    () => client.deliver(RESULT),
    (error) => {
      assert.ok(error instanceof ResultDeliveryError)
      assert.equal(error.code, "MEDIA_NOT_CONFIGURED")
      assert.equal(error.retryable, true)
      return true
    }
  )
  assert.equal(nonces.length, 3, "each attempt must be signed again")
  assert.equal(new Set(nonces).size, 3, "a retry must not replay the previous nonce")
})

test("a transient failure that clears is delivered on the next attempt", async () => {
  let attempts = 0
  const client = createResultClient(
    { url: "https://api.forma.test/r", keyId: KEY_ID, secret: SECRET },
    {
      sleep: async () => {},
      fetchImpl: async () => {
        attempts += 1
        if (attempts === 1) throw new TypeError("fetch failed")
        return response(200, { asset_id: RESULT.asset_id, state: "available" })
      },
    }
  )

  const outcome = await client.deliver(RESULT)
  assert.equal(outcome.status, 200)
  assert.equal(attempts, 2)
})

test("a network failure is reported by name, never by URL", async () => {
  const client = createResultClient(
    { url: "https://api.forma.test/r?signature=leak", keyId: KEY_ID, secret: SECRET },
    {
      attempts: 1,
      fetchImpl: async () => {
        throw new TypeError("fetch failed")
      },
    }
  )

  await assert.rejects(
    () => client.deliver(RESULT),
    (error) => {
      assert.ok(error instanceof ResultDeliveryError)
      assert.equal(error.status, null)
      assert.equal(error.code, "TypeError")
      assert.ok(!error.message.includes("leak"))
      return true
    }
  )
})

/**
 * The two quote sinks (§9.7 items 2567/2590).
 *
 * Each client must sign with its *own* purpose prefix, because Medusa verifies
 * the prefix as part of the signed string: a swapped or copy-pasted prefix is a
 * 401 on every delivery, and only a test of the producer half catches it before
 * an inbox full of quotes sits unanalysed.
 */
const QUOTE_RESULT = {
  schema_version: 1,
  job_id: "6f1a1c0e-5c3b-4b8f-9a6f-2f6a1b0c9d8e",
  asset_id: "qasset_01M8SZEM0000000000000000",
  spec_revision: 1,
  input_sha256: "c".repeat(64),
  parser_version: "1.0.0",
  result: "rejected",
  reason: "E_MAGIC",
}

const QUOTE_FAILURE = {
  job_id: "6f1a1c0e-5c3b-4b8f-9a6f-2f6a1b0c9d8e",
  asset_id: "qasset_01M8SZEM0000000000000000",
  spec_revision: 1,
  failure_code: "timeout",
}

function captureFetch(status, body) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return new Response(JSON.stringify(body ?? {}), {
      status,
      headers: { "content-type": "application/json" },
    })
  }
  return { calls, fetchImpl }
}

test("the quote result client signs under its own prefix", async () => {
  const { calls, fetchImpl } = captureFetch(200)
  const client = createQuoteResultClient(
    { url: "https://api.forma.test/internal/custom/quotes/analysis-results", keyId: KEY_ID, secret: SECRET },
    { fetchImpl, now: () => new Date(1_700_000_000_000), nonce: () => "n".repeat(32) },
  )

  assert.deepEqual(await client.deliver(QUOTE_RESULT), { status: 200, replayed: false })
  assert.equal(calls.length, 1)

  const body = calls[0].init.body
  assert.deepEqual(JSON.parse(body), QUOTE_RESULT)
  const expected = createHmac("sha256", SECRET)
    .update(
      [
        QUOTE_RESULT_SIGNATURE_PREFIX,
        KEY_ID,
        "1700000000000",
        "n".repeat(32),
        createHash("sha256").update(body).digest("hex"),
      ].join("\n"),
    )
    .digest("hex")
  assert.equal(calls[0].init.headers[RESULT_HEADERS.signature], expected)
  assert.notEqual(QUOTE_RESULT_SIGNATURE_PREFIX, RESULT_SIGNATURE_PREFIX)
})

test("the failure client signs under the failure prefix and treats FAILURE_REPLAYED as success", async () => {
  const { calls, fetchImpl } = captureFetch(409, { code: "FAILURE_REPLAYED" })
  const client = createQuoteFailureClient(
    { url: "https://api.forma.test/internal/custom/quotes/analysis-failures", keyId: KEY_ID, secret: SECRET },
    { fetchImpl, now: () => new Date(1_700_000_000_000), nonce: () => "m".repeat(32) },
  )

  assert.deepEqual(await client.report(QUOTE_FAILURE), { status: 409, replayed: true })

  const body = calls[0].init.body
  const expected = createHmac("sha256", SECRET)
    .update(
      [
        QUOTE_FAILURE_SIGNATURE_PREFIX,
        KEY_ID,
        "1700000000000",
        "m".repeat(32),
        createHash("sha256").update(body).digest("hex"),
      ].join("\n"),
    )
    .digest("hex")
  assert.equal(calls[0].init.headers[RESULT_HEADERS.signature], expected)
  assert.notEqual(QUOTE_FAILURE_SIGNATURE_PREFIX, QUOTE_RESULT_SIGNATURE_PREFIX)
})

test("the failure client does not accept the result sink's replay code", async () => {
  const { fetchImpl } = captureFetch(409, { code: "RESULT_REPLAYED" })
  const client = createQuoteFailureClient(
    { url: "https://api.forma.test/internal/custom/quotes/analysis-failures", keyId: KEY_ID, secret: SECRET },
    { fetchImpl, attempts: 1 },
  )

  await assert.rejects(
    () => client.report(QUOTE_FAILURE),
    (error) => error instanceof ResultDeliveryError && error.code === "RESULT_REPLAYED" && error.retryable === false,
  )
})
