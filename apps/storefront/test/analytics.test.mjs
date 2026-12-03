import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  ANALYTICS_CONSENT_COOKIE,
  ANALYTICS_CONSENT_MAX_AGE_SECONDS,
  ANALYTICS_ID_COOKIE,
  clearedAnalyticsCookies,
  formatAnonymousId,
  prepareAnalyticsEvent,
  readAnalyticsState,
  readCookieValue,
  serializeAnalyticsIdCookie,
  serializeConsentCookie,
} from "../src/lib/analytics/consent.ts";

/**
 * The consent gate for the portrait funnel (§9.6 item 2341, D-42).
 *
 * These pin the two things that must not drift: nothing is reported without an
 * explicit grant, and the body that leaves the browser is exactly the
 * allowlisted event. The tracker's own transport is deliberately not tested here
 * — the route's matrix proves that end against a collector.
 */

const ID = "0123456789abcdef0123456789abcdef";
const header = (...pairs) => pairs.map(([name, value]) => `${name}=${value}`).join("; ");

describe("reading the cookie header", () => {
  test("finds a value among unrelated cookies and ignores a prefix collision", () => {
    const raw = header(["theme", "dark"], [ANALYTICS_ID_COOKIE, ID]);
    assert.equal(readCookieValue(raw, ANALYTICS_ID_COOKIE), ID);
    assert.equal(readCookieValue(raw, "forma_analytics"), null);
    assert.equal(readCookieValue("", ANALYTICS_ID_COOKIE), null);
    assert.equal(readCookieValue(undefined, ANALYTICS_ID_COOKIE), null);
  });

  test("treats an empty value as absent", () => {
    assert.equal(readCookieValue(header([ANALYTICS_ID_COOKIE, ""]), ANALYTICS_ID_COOKIE), null);
  });
});

describe("readAnalyticsState", () => {
  test("no cookie means no consent and no identity", () => {
    assert.deepEqual(readAnalyticsState(null), { consent: null, id: null });
  });

  test("a denial wins even when an id is still present", () => {
    const raw = header(
      [ANALYTICS_CONSENT_COOKIE, "denied"],
      [ANALYTICS_ID_COOKIE, ID],
    );
    assert.deepEqual(readAnalyticsState(raw), { consent: "denied", id: null });
  });

  test("an id without a grant is not an identity", () => {
    assert.deepEqual(readAnalyticsState(header([ANALYTICS_ID_COOKIE, ID])), {
      consent: null,
      id: null,
    });
  });

  test("a granted choice with a malformed id reports the choice, not an identity", () => {
    for (const bad of ["not-an-id", ID.toUpperCase(), ID.slice(0, 31), `visitor_${ID}`]) {
      assert.deepEqual(
        readAnalyticsState(header([ANALYTICS_CONSENT_COOKIE, "granted"], [ANALYTICS_ID_COOKIE, bad])),
        { consent: "granted", id: null },
        `accepted ${bad}`,
      );
    }
  });

  test("a granted choice with a valid id is the only way to get one", () => {
    assert.deepEqual(
      readAnalyticsState(header([ANALYTICS_CONSENT_COOKIE, "granted"], [ANALYTICS_ID_COOKIE, ID])),
      { consent: "granted", id: ID },
    );
  });

  test("an unrecognised consent value reads as undecided", () => {
    assert.equal(readAnalyticsState(header([ANALYTICS_CONSENT_COOKIE, "yes"])).consent, null);
  });
});

describe("writing the choice", () => {
  test("both cookies are path-scoped, lax and bounded in time", () => {
    for (const value of [
      serializeConsentCookie("granted", false),
      serializeConsentCookie("denied", false),
      serializeAnalyticsIdCookie(ID, false),
    ]) {
      assert.match(value, /; Path=\//);
      assert.match(value, /; SameSite=Lax/);
      assert.match(value, new RegExp(`; Max-Age=${ANALYTICS_CONSENT_MAX_AGE_SECONDS}`));
      assert.doesNotMatch(value, /Secure/);
    }
  });

  test("https gets Secure, and http does not pretend to", () => {
    assert.match(serializeConsentCookie("granted", true), /; Secure$/);
    assert.doesNotMatch(serializeConsentCookie("granted", false), /; Secure/);
  });

  test("a withdrawal expires both cookies", () => {
    const cleared = clearedAnalyticsCookies(false);
    assert.equal(cleared.length, 2);
    for (const value of cleared) assert.match(value, /Max-Age=0/);
    assert.ok(cleared.some((value) => value.startsWith(`${ANALYTICS_CONSENT_COOKIE}=denied`)));
  });

  test("refuses to store anything that is not an anonymous id", () => {
    assert.throws(() => serializeAnalyticsIdCookie("customer_123", false));
  });
});

describe("formatAnonymousId", () => {
  test("is 32 lowercase hex from 16 random bytes", () => {
    const bytes = new Uint8Array(16).map((_, index) => index * 16);
    const id = formatAnonymousId(bytes);
    assert.equal(id?.length, 32);
    assert.match(id, /^[0-9a-f]{32}$/);
  });

  test("is stable — the same bytes give the same id", () => {
    const bytes = new Uint8Array(16).fill(7);
    assert.equal(formatAnonymousId(bytes), formatAnonymousId(bytes));
  });

  test("refuses short input instead of padding it", () => {
    assert.equal(formatAnonymousId(new Uint8Array(8)), null);
    assert.equal(formatAnonymousId(new Uint8Array(0)), null);
  });
});

describe("prepareAnalyticsEvent", () => {
  test("accepts an allowlisted start and returns its dedupe key", () => {
    const prepared = prepareAnalyticsEvent({
      name: "portrait_start",
      id: ID,
      data: { subject_type: "solo", style_key: "classical" },
    });
    assert.equal(prepared.ok, true);
    assert.deepEqual(prepared.body.data, { subject_type: "solo", style_key: "classical" });
    assert.equal(prepared.dedupeKey, "portrait_start:");
  });

  test("refuses the gift note, a filename and a url", () => {
    for (const [name, data] of [
      ["portrait_start", { gift_note: "for mother" }],
      ["portrait_photo_upload", { display_filename: "me.jpg" }],
      ["portrait_proof_view", { url: "https://storage/x" }],
    ]) {
      const prepared = prepareAnalyticsEvent({ name, id: ID, data });
      assert.equal(prepared.ok, false, `${name} accepted ${Object.keys(data)}`);
      assert.equal(prepared.reason, "property_not_allowed");
    }
  });

  test("refuses a missing or foreign id before the tracker ever posts", () => {
    assert.equal(prepareAnalyticsEvent({ name: "portrait_start", id: null }).ok, false);
    assert.equal(prepareAnalyticsEvent({ name: "portrait_start", id: "abc" }).reason, "bad_id");
  });

  test("a payment carries no identifier, and each purpose is its own step", () => {
    const deposit = prepareAnalyticsEvent({ name: "portrait_deposit", id: ID });
    const balance = prepareAnalyticsEvent({ name: "portrait_balance_paid", id: ID });

    assert.equal(deposit.ok && balance.ok, true);
    assert.equal(deposit.body.data, undefined);
    assert.notEqual(deposit.dedupeKey, balance.dedupeKey);

    // §9.5: a payment id is not analytics. It is refused, never silently dropped.
    const withCharge = prepareAnalyticsEvent({
      name: "portrait_deposit",
      id: ID,
      data: { charge_id: "ch_1" },
    });
    assert.equal(withCharge.ok, false);
    assert.equal(withCharge.reason, "property_not_allowed");
  });
});
