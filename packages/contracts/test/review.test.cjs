/**
 * Contract tests for the verified-review rules (§9.8 item 6).
 *
 * Two failures are worth pinning here, because neither is visible at runtime:
 *
 * 1. **A client-supplied verification or status field must be refused, not
 *    stripped.** The schema is strict, so a body carrying `verified: true` or
 *    `status: "published"` is a 400 naming the key instead of a silently
 *    accepted review that claims to be published.
 * 2. **An average is arithmetic over published integer ratings.** A float, a
 *    zero or a six must not reach the table, because the page renders a star row
 *    and a distribution with five buckets.
 */
const assert = require("node:assert/strict")
const { test, describe } = require("node:test")

const {
  REVIEW_ELIGIBLE_FULFILLMENT,
  REVIEW_LIMITS,
  REVIEW_STATUSES,
  emptyRatingSummary,
  isReviewEligibleFulfillment,
  reviewModerateSchema,
  reviewSubmitSchema,
  summariseRatings,
} = require("../dist/review.js")

const valid = {
  order_id: "order_01M8SZEMAAAAAAAAAAAAAAAA",
  line_item_id: "item_01M8SZEMBBBBBBBBBBBBBBBB",
  rating: 5,
  body: "The finish is better than the photographs suggested.",
}

describe("review submission", () => {
  test("accepts the minimal body and keeps the optional title absent", () => {
    const parsed = reviewSubmitSchema.parse(valid)
    assert.equal(parsed.rating, 5)
    assert.equal(parsed.title, undefined)
  })

  test("refuses a client-supplied verification or moderation field", () => {
    for (const key of ["verified", "status", "published_at", "customer_id", "product_id"]) {
      const result = reviewSubmitSchema.safeParse({ ...valid, [key]: "x" })
      assert.equal(result.success, false, `${key} was accepted`)
      assert.match(
        JSON.stringify(result.error.issues),
        new RegExp(key),
        `the refusal did not name ${key}`,
      )
    }
  })

  test("refuses a rating that is not an integer 1-5", () => {
    for (const rating of [0, 6, 4.5, "5", null]) {
      assert.equal(
        reviewSubmitSchema.safeParse({ ...valid, rating }).success,
        false,
        `rating ${String(rating)} was accepted`,
      )
    }
  })

  test("bounds the body and the title", () => {
    assert.equal(
      reviewSubmitSchema.safeParse({ ...valid, body: "too short" }).success,
      false,
    )
    assert.equal(
      reviewSubmitSchema.safeParse({
        ...valid,
        body: "x".repeat(REVIEW_LIMITS.body + 1),
      }).success,
      false,
    )
    assert.equal(
      reviewSubmitSchema.safeParse({
        ...valid,
        title: "t".repeat(REVIEW_LIMITS.title + 1),
      }).success,
      false,
    )
  })

  test("refuses an id that could escape a path", () => {
    for (const order_id of ["../etc/passwd", "order id", "order/01", ""]) {
      assert.equal(
        reviewSubmitSchema.safeParse({ ...valid, order_id }).success,
        false,
        `order_id ${JSON.stringify(order_id)} was accepted`,
      )
    }
  })

  test("moderation is exactly publish or reject, with an optional reason", () => {
    assert.equal(reviewModerateSchema.safeParse({ action: "publish" }).success, true)
    assert.equal(reviewModerateSchema.safeParse({ action: "reject", reason: "off-topic" }).success, true)
    assert.equal(reviewModerateSchema.safeParse({ action: "delete" }).success, false)
    assert.equal(
      reviewModerateSchema.safeParse({ action: "publish", status: "published" }).success,
      false,
    )
  })
})

describe("rating summary", () => {
  test("an empty set has no average, not a zero", () => {
    const summary = emptyRatingSummary()
    assert.equal(summary.average, null)
    assert.equal(summary.count, 0)
    assert.deepEqual(summary.distribution, { "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 })
  })

  test("the average is over every published rating, rounded to one decimal", () => {
    const summary = summariseRatings([5, 4, 4])
    assert.equal(summary.count, 3)
    assert.equal(summary.average, 4.3)
    assert.deepEqual(summary.distribution, { "1": 0, "2": 0, "3": 0, "4": 2, "5": 1 })
  })

  test("a value the star row cannot render is skipped, not averaged in", () => {
    const summary = summariseRatings([5, 0, 6, 4.5, Number.NaN])
    assert.equal(summary.count, 1)
    assert.equal(summary.average, 5)
  })
})

describe("the vocabulary", () => {
  test("statuses are the three the module writes", () => {
    assert.deepEqual([...REVIEW_STATUSES], ["pending", "published", "rejected"])
  })

  test("eligibility starts at shipped, never at fulfilled or placed", () => {
    assert.equal(isReviewEligibleFulfillment("delivered"), true)
    assert.equal(isReviewEligibleFulfillment("partially_shipped"), true)
    for (const value of ["fulfilled", "partially_fulfilled", "not_fulfilled", "canceled", ""]) {
      assert.equal(isReviewEligibleFulfillment(value), false, `${value} was eligible`)
    }
    assert.equal(REVIEW_ELIGIBLE_FULFILLMENT.includes("delivered"), true)
  })
})
