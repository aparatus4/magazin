import assert from "node:assert/strict";
import { test } from "node:test";
import {
  NEWSLETTER_EMAIL_MAX_LENGTH,
  NEWSLETTER_HONEYPOT_FIELD,
  NEWSLETTER_RATE_LIMIT_MAX,
  NEWSLETTER_RATE_LIMIT_WINDOW_MS,
  consumeNewsletterQuota,
  newsletterClientKey,
  newsletterEmailProblem,
  normalizeNewsletterEmail,
  parseNewsletterSubmission,
  resendOutcome,
} from "../src/lib/newsletter/policy.ts";

// --- the address -----------------------------------------------------------

test("an address is trimmed and lowercased before storage", () => {
  assert.equal(normalizeNewsletterEmail("  Ana.Popescu@Example.RO "), "ana.popescu@example.ro");
  assert.equal(normalizeNewsletterEmail("\tana@example.ro\n"), "ana@example.ro");
});

test("a non-string or blank value normalises to null", () => {
  for (const value of [null, undefined, 42, "", "   "]) {
    assert.equal(normalizeNewsletterEmail(value), null);
  }
});

test("a well-formed address passes", () => {
  for (const email of [
    "ana@example.ro",
    "ana.popescu+news@mail.example.co.uk",
    "a_b-c'd@sub.example.com",
  ]) {
    assert.equal(newsletterEmailProblem(email), null);
  }
});

test("obvious junk is rejected rather than sent to the provider", () => {
  for (const email of [
    "ana",
    "ana@",
    "@example.ro",
    "ana@@example.ro",
    "ana@example",
    "ana..popescu@example.ro",
    ".ana@example.ro",
    "ana@.example.ro",
    "ana@example..ro",
    "ana popescu@example.ro",
    "ana @example.ro",
    "a\u0000na@example.ro",
  ]) {
    assert.equal(newsletterEmailProblem(email), "invalid", email);
  }
});

test("an over-long address is reported as such, an empty one as empty", () => {
  const local = "a".repeat(NEWSLETTER_EMAIL_MAX_LENGTH);
  assert.equal(newsletterEmailProblem(`${local}@example.ro`), "too_long");
  assert.equal(newsletterEmailProblem(""), "empty");
  assert.equal(newsletterEmailProblem("   "), "empty");
});

// --- the submission --------------------------------------------------------

test("a clean submission is accepted with the normalised address", () => {
  const parsed = parseNewsletterSubmission({ email: " Ana@Example.ro ", honeypot: "" });
  assert.deepEqual(parsed, { status: "accept", email: "ana@example.ro" });
});

test("a filled honeypot is discarded before the address is even judged", () => {
  const parsed = parseNewsletterSubmission({
    email: "not-an-address",
    honeypot: "FORMA studio",
  });
  assert.deepEqual(parsed, { status: "discard" });
});

test("a whitespace-only honeypot is treated as untouched", () => {
  const parsed = parseNewsletterSubmission({ email: "ana@example.ro", honeypot: "   " });
  assert.equal(parsed.status, "accept");
});

test("an invalid address is rejected with its problem", () => {
  assert.deepEqual(parseNewsletterSubmission({ email: "nope" }), {
    status: "reject",
    problem: "invalid",
  });
  assert.deepEqual(parseNewsletterSubmission({ email: "" }), {
    status: "reject",
    problem: "empty",
  });
});

test("the honeypot field name is the one the form actually posts", () => {
  assert.equal(NEWSLETTER_HONEYPOT_FIELD, "company");
});

// --- the throttle ----------------------------------------------------------

test("a client gets three signups per window and is refused the fourth", () => {
  const start = 1_700_000_000_000;
  let quota;

  for (let attempt = 1; attempt <= NEWSLETTER_RATE_LIMIT_MAX; attempt += 1) {
    const decision = consumeNewsletterQuota(quota, start + attempt);
    assert.equal(decision.allowed, true, `attempt ${attempt}`);
    quota = decision.quota;
  }

  const refused = consumeNewsletterQuota(quota, start + 5);
  assert.equal(refused.allowed, false);
  assert.equal(refused.quota.count, NEWSLETTER_RATE_LIMIT_MAX);
});

test("the window resets once it expires", () => {
  const start = 1_700_000_000_000;
  const full = { count: NEWSLETTER_RATE_LIMIT_MAX, resetAt: start + NEWSLETTER_RATE_LIMIT_WINDOW_MS };
  assert.equal(consumeNewsletterQuota(full, start + 1).allowed, false);

  const reset = consumeNewsletterQuota(full, start + NEWSLETTER_RATE_LIMIT_WINDOW_MS);
  assert.equal(reset.allowed, true);
  assert.equal(reset.quota.count, 1);
  assert.equal(reset.quota.resetAt, start + NEWSLETTER_RATE_LIMIT_WINDOW_MS * 2);
});

test("an unknown client is throttled by nothing until it submits", () => {
  assert.equal(newsletterClientKey(null), "");
  assert.equal(newsletterClientKey(""), "");
  assert.equal(consumeNewsletterQuota(undefined, 0).allowed, true);
});

test("the throttle key is one bounded address, never a raw header list", () => {
  assert.equal(newsletterClientKey("203.0.113.7"), "203.0.113.7");
  assert.equal(newsletterClientKey("x".repeat(80)), "");
  assert.equal(newsletterClientKey(null), "");
});

// --- the provider answer ---------------------------------------------------

test("a created contact and a duplicate both count as subscribed", () => {
  // Resend answers 201 for a new contact and 409 when the address is on the
  // list already; neither may be reported as a failure to the visitor.
  assert.equal(resendOutcome(200), "subscribed");
  assert.equal(resendOutcome(201), "subscribed");
  assert.equal(resendOutcome(409), "subscribed");
});

test("a refused or broken provider is a failure, never a quiet success", () => {
  for (const status of [400, 401, 403, 422, 429, 500, 503]) {
    assert.equal(resendOutcome(status), "failed", String(status));
  }
});
