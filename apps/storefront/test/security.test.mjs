import assert from "node:assert/strict";
import { test } from "node:test";
import {
  IDEMPOTENCY_KEY_TTL_MS,
  IDEMPOTENCY_MAX_KEYS,
  MutationRejectedError,
  checkMutationOrigin,
  clientAddress,
  consumeRateWindow,
  isIdempotencyKey,
  mutationErrorKey,
  parseIdempotencyCookie,
  pruneIdempotencyKeys,
  registerIdempotencyKey,
  serializeIdempotencyRecords,
} from "../src/lib/security/policy.ts";

const facts = (overrides = {}) => ({
  origin: null,
  secFetchSite: null,
  referer: null,
  host: "shop.forma.example",
  siteOrigin: "https://shop.forma.example",
  allowLoopback: false,
  ...overrides,
});

test("a same-origin Origin header is allowed", () => {
  assert.equal(checkMutationOrigin(facts({ origin: "https://shop.forma.example" })), "allow");
});

test("an Origin that matches the request host is allowed", () => {
  // A preview or alternate hostname still proves a browser sent it from us.
  assert.equal(
    checkMutationOrigin(
      facts({ origin: "https://staging.forma.example", host: "staging.forma.example" }),
    ),
    "allow",
  );
});

test("a foreign Origin is rejected", () => {
  assert.equal(checkMutationOrigin(facts({ origin: "https://evil.example" })), "foreign");
});

test("an opaque Origin is rejected", () => {
  assert.equal(checkMutationOrigin(facts({ origin: "null" })), "foreign");
});

test("an unparseable Origin is rejected", () => {
  assert.equal(checkMutationOrigin(facts({ origin: "not a url" })), "foreign");
});

test("a non-http Origin (a browser extension scheme) is rejected", () => {
  assert.equal(checkMutationOrigin(facts({ origin: "chrome-extension://abcdef" })), "foreign");
});

test("a missing Origin with Sec-Fetch-Site: same-origin is allowed", () => {
  assert.equal(checkMutationOrigin(facts({ secFetchSite: "same-origin" })), "allow");
});

test("a missing Origin with only a cross-site Sec-Fetch-Site is rejected", () => {
  assert.equal(checkMutationOrigin(facts({ secFetchSite: "cross-site" })), "missing");
});

test("a missing Origin falls back to a same-origin Referer", () => {
  assert.equal(
    checkMutationOrigin(facts({ referer: "https://shop.forma.example/ro/products/halo-lamp" })),
    "allow",
  );
});

test("a foreign Referer without an Origin is rejected", () => {
  assert.equal(checkMutationOrigin(facts({ referer: "https://evil.example/steal" })), "missing");
});

test("a request with no origin evidence at all is rejected", () => {
  // A non-browser client posts no Origin, no Sec-Fetch-Site and no Referer.
  assert.equal(checkMutationOrigin(facts()), "missing");
});

test("loopback origins are trusted only when explicitly allowed", () => {
  const local = facts({
    origin: "http://localhost:3000",
    host: "localhost:3000",
    siteOrigin: "http://localhost:3000",
  });
  assert.equal(checkMutationOrigin(local), "allow");
  assert.equal(checkMutationOrigin({ ...local, allowLoopback: false }), "allow");

  const sibling = facts({
    origin: "http://127.0.0.1:5173",
    host: "localhost:3000",
    siteOrigin: "http://localhost:3000",
    allowLoopback: true,
  });
  assert.equal(checkMutationOrigin(sibling), "allow");
  assert.equal(checkMutationOrigin({ ...sibling, allowLoopback: false }), "foreign");
});

test("a window allows up to its limit and then refuses", () => {
  const rule = { limit: 3, windowMs: 60_000 };
  let window;

  for (let index = 1; index <= 3; index += 1) {
    const result = consumeRateWindow(window, 1_000, rule);
    assert.equal(result.allowed, true);
    assert.equal(result.window.count, index);
    window = result.window;
  }

  const blocked = consumeRateWindow(window, 1_500, rule);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterMs, 59_500);
});

test("a window resets once its interval has elapsed", () => {
  const rule = { limit: 1, windowMs: 60_000 };
  const first = consumeRateWindow(undefined, 0, rule);
  assert.equal(first.allowed, true);

  assert.equal(consumeRateWindow(first.window, 59_999, rule).allowed, false);

  const next = consumeRateWindow(first.window, 60_000, rule);
  assert.equal(next.allowed, true);
  assert.equal(next.window.count, 1);
  assert.equal(next.window.resetAt, 120_000);
});

test("clientAddress prefers Cloudflare's header, then the nearest forwarded hop, then the real ip", () => {
  // Cloudflare overwrites `cf-connecting-ip` at the edge, so it is the only
  // address in the chain a visitor cannot choose. The *last* XFF hop is the one
  // the nearest proxy appended; the first is whatever the client sent, so
  // trusting it was a bypass that cost one header.
  assert.equal(clientAddress("1.2.3.4, 203.0.113.9", "10.0.0.1", "198.51.100.7"), "198.51.100.7");
  assert.equal(clientAddress("203.0.113.9, 10.0.0.1", null), "10.0.0.1");
  assert.equal(clientAddress("6.6.6.6, 203.0.113.9", null), "203.0.113.9");
  assert.equal(clientAddress(" 203.0.113.9 ", "10.0.0.1"), "203.0.113.9");
  assert.equal(clientAddress(null, "10.0.0.1"), "10.0.0.1");
  assert.equal(clientAddress(null, null), null);
  assert.equal(clientAddress("x".repeat(65), null), null);
  assert.equal(clientAddress("x".repeat(65), "10.0.0.1", "y".repeat(65)), "10.0.0.1");
});

test("idempotency keys must look like opaque tokens", () => {
  assert.equal(isIdempotencyKey("2f1c4bb0-9a1e-4b5d-8f01-2ce2a1f3d4e5"), true);
  assert.equal(isIdempotencyKey("short"), false);
  assert.equal(isIdempotencyKey("x".repeat(65)), false);
  assert.equal(isIdempotencyKey("has space in it 0123456789"), false);
  assert.equal(isIdempotencyKey(undefined), false);
});

test("a key is accepted once and reported as a replay the second time", () => {
  const key = "2f1c4bb0-9a1e-4b5d-8f01-2ce2a1f3d4e5";
  const first = registerIdempotencyKey([], key, 1_000);
  assert.equal(first.replayed, false);
  assert.equal(first.records.length, 1);

  const replay = registerIdempotencyKey(first.records, key, 1_500);
  assert.equal(replay.replayed, true);
  assert.equal(replay.records.length, 1);
});

test("expired keys are forgotten so the window does not leak", () => {
  const key = "2f1c4bb0-9a1e-4b5d-8f01-2ce2a1f3d4e5";
  const first = registerIdempotencyKey([], key, 0);
  assert.equal(first.replayed, false);

  const later = registerIdempotencyKey(first.records, key, IDEMPOTENCY_KEY_TTL_MS + 1);
  assert.equal(later.replayed, false);
});

test("the key list stays bounded and keeps the newest keys", () => {
  let records = [];
  for (let index = 0; index < IDEMPOTENCY_MAX_KEYS + 4; index += 1) {
    const key = `2f1c4bb0-9a1e-4b5d-8f01-${String(index).padStart(12, "0")}`;
    const result = registerIdempotencyKey(records, key, index);
    assert.equal(result.replayed, false);
    records = result.records;
  }

  assert.equal(records.length, IDEMPOTENCY_MAX_KEYS);
  assert.equal(records[0].key.endsWith("0011"), true);
});

test("pruning drops malformed records instead of trusting them", () => {
  const pruned = pruneIdempotencyKeys(
    [
      { key: "2f1c4bb0-9a1e-4b5d-8f01-2ce2a1f3d4e5", usedAt: 0 },
      { key: "bad key", usedAt: 0 },
      { key: "3f1c4bb0-9a1e-4b5d-8f01-2ce2a1f3d4e5", usedAt: Number.NaN },
    ],
    10,
  );
  assert.equal(pruned.length, 1);
});

test("the cookie reader tolerates garbage and round-trips real records", () => {
  assert.deepEqual(parseIdempotencyCookie(undefined), []);
  assert.deepEqual(parseIdempotencyCookie("not json"), []);
  assert.deepEqual(parseIdempotencyCookie('{"key":"x"}'), []);
  assert.deepEqual(parseIdempotencyCookie('[{"key":5}]'), []);

  const records = [{ key: "2f1c4bb0-9a1e-4b5d-8f01-2ce2a1f3d4e5", usedAt: 1_000 }];
  assert.deepEqual(parseIdempotencyCookie(serializeIdempotencyRecords(records)), records);
});

test("mutation rejections map to a throttled or generic message key", () => {
  assert.equal(mutationErrorKey(new MutationRejectedError("rate_limited")), "errorThrottled");
  assert.equal(mutationErrorKey(new MutationRejectedError("origin_rejected")), "errorGeneric");
  assert.equal(mutationErrorKey(new Error("unrelated")), null);
});
