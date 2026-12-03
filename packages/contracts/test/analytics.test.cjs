/**
 * Contract tests for the portrait funnel analytics (§9.6 item 2341, D-42).
 *
 * The event set and every property allowlist are asserted by name, because the
 * failure this contract exists to prevent is silent: Umami accepts any string,
 * so a caller that attaches a gift note, a filename or a signed URL would be
 * counted rather than refused, and nobody would see it in a funnel.
 *
 * Run against the built output (`pnpm --filter @forma/contracts test` builds
 * first) so the package is exercised exactly as the storefront and Medusa
 * consume it.
 */
const assert = require("node:assert/strict")
const { test, describe } = require("node:test")

const {
  ANALYTICS_EVENTS,
  ANALYTICS_EVENT_PROPERTIES,
  ANALYTICS_MAX_PROPERTIES,
  ANONYMOUS_ANALYTICS_ID_PATTERN,
  analyticsDedupeKey,
  validateAnalyticsEvent,
} = require("../dist/analytics.js")

const ID = "0123456789abcdef0123456789abcdef"

describe("the event set", () => {
  test("is exactly the six events D-42 names, in funnel order", () => {
    assert.deepEqual([...ANALYTICS_EVENTS], [
      "portrait_start",
      "portrait_photo_upload",
      "portrait_proof_view",
      "portrait_proof_approved",
      "portrait_deposit",
      "portrait_balance_paid",
    ])
  })

  test("every event declares a property allowlist and nothing declares an unknown event", () => {
    for (const event of ANALYTICS_EVENTS) {
      assert.ok(Array.isArray(ANALYTICS_EVENT_PROPERTIES[event]), `${event} has no allowlist`)
    }
    assert.deepEqual(
      Object.keys(ANALYTICS_EVENT_PROPERTIES).sort(),
      [...ANALYTICS_EVENTS].sort(),
    )
  })

  test("no allowlisted property can carry free text, a file, a URL or a secret", () => {
    const forbidden = /(note|filename|file_name|url|sha|email|phone|message|token|secret|address|name$)/i
    for (const [event, properties] of Object.entries(ANALYTICS_EVENT_PROPERTIES)) {
      for (const property of properties) {
        assert.equal(
          forbidden.test(property),
          false,
          `${event}.${property} looks like free text or a secret carrier`,
        )
      }
    }
  })

  test("the anonymous id is 32 lowercase hex, not a prefixed uuid", () => {
    assert.ok(ANONYMOUS_ANALYTICS_ID_PATTERN.test(ID))
    assert.equal(ANONYMOUS_ANALYTICS_ID_PATTERN.test(`visitor_${ID}`), false)
    assert.equal(ANONYMOUS_ANALYTICS_ID_PATTERN.test(ID.toUpperCase()), false)
    assert.equal(ANONYMOUS_ANALYTICS_ID_PATTERN.test(ID.slice(0, 31)), false)
  })
})

describe("validateAnalyticsEvent", () => {
  test("accepts a start with the brief's own option keys", () => {
    const verdict = validateAnalyticsEvent({
      name: "portrait_start",
      id: ID,
      data: { subject_type: "person", style_key: "classic", size_key: "m", finish_key: "marble" },
    })
    assert.equal(verdict.ok, true)
    assert.deepEqual(verdict.event.data, {
      subject_type: "person",
      style_key: "classic",
      size_key: "m",
      finish_key: "marble",
    })
  })

  test("accepts an event with no properties at all", () => {
    assert.equal(validateAnalyticsEvent({ name: "portrait_proof_view", id: ID }).ok, true)
  })

  test("refuses the gift note, the filename and the page url by name", () => {
    for (const [name, data] of [
      ["portrait_start", { gift_note: "for my mother" }],
      ["portrait_photo_upload", { display_filename: "portrait.jpg" }],
      ["portrait_proof_view", { url: "/ro/account/commissions/01H" }],
      ["portrait_deposit", { amount_minor: 42000, charge_id: "ch_1" }],
    ]) {
      const verdict = validateAnalyticsEvent({ name, id: ID, data })
      assert.equal(verdict.ok, false, `${name} accepted ${Object.keys(data).join(",")}`)
      assert.equal(verdict.reason, "property_not_allowed")
    }
  })

  test("refuses a non-token property value and a nested object", () => {
    assert.deepEqual(
      validateAnalyticsEvent({ name: "portrait_start", id: ID, data: { subject_type: "a person, smiling" } }),
      { ok: false, reason: "shape" },
    )
    assert.deepEqual(
      validateAnalyticsEvent({ name: "portrait_start", id: ID, data: { subject_type: { a: 1 } } }),
      { ok: false, reason: "shape" },
    )
  })

  test("refuses unknown events, bad ids and oversized property sets", () => {
    assert.equal(validateAnalyticsEvent({ name: "portrait_photo", id: ID }).reason, "unknown_event")
    assert.equal(validateAnalyticsEvent({ name: "portrait_start", id: "not-an-id" }).reason, "bad_id")
    assert.equal(
      validateAnalyticsEvent({ name: "portrait_start", id: ID, data: { subject_type: "x" }, extra: 1 }).ok,
      false,
    )

    const data = { subject_type: "a", style_key: "b", size_key: "c", finish_key: "d", plinth_key: "e", x: "f" }
    assert.ok(Object.keys(data).length > ANALYTICS_MAX_PROPERTIES)
    assert.equal(
      validateAnalyticsEvent({ name: "portrait_start", id: ID, data }).reason,
      "too_many_properties",
    )
  })

  test("keeps the payment events to a dedupe value", () => {
    assert.equal(
      validateAnalyticsEvent({ name: "portrait_deposit", id: ID, data: { charge_id: "ch_01HABC" } }).ok,
      true,
    )
    assert.equal(
      validateAnalyticsEvent({ name: "portrait_balance_paid", id: ID, data: { proof_revision: 2 } }).ok,
      false,
    )
  })
})

describe("analyticsDedupeKey", () => {
  test("separates two payments and two proof revisions", () => {
    const deposit = { name: "portrait_deposit", id: ID, data: { charge_id: "ch_1" } }
    const balance = { name: "portrait_balance_paid", id: ID, data: { charge_id: "ch_2" } }
    assert.notEqual(analyticsDedupeKey(deposit), analyticsDedupeKey(balance))

    const proofOne = { name: "portrait_proof_view", id: ID, data: { proof_revision: 1 } }
    const proofTwo = { name: "portrait_proof_view", id: ID, data: { proof_revision: 2 } }
    assert.notEqual(analyticsDedupeKey(proofOne), analyticsDedupeKey(proofTwo))
  })

  test("gives a property-less event one key per session", () => {
    const a = { name: "portrait_proof_view", id: ID }
    assert.equal(analyticsDedupeKey(a), analyticsDedupeKey({ ...a }))
    assert.equal(analyticsDedupeKey(a), "portrait_proof_view:")
  })
})
