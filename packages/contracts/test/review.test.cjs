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
  REVIEW_PHOTO_LIMITS,
  REVIEW_STATUSES,
  emptyRatingSummary,
  isReviewEligibleFulfillment,
  reviewModerateSchema,
  reviewPhotoUploadSchema,
  reviewSubmitBodySchema,
  reviewSubmitSchema,
  sniffImageType,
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

/**
 * The two subjects a review may name (§5.3 "Review module": a product **or** a
 * service).
 *
 * The union is the whole point: a body that names both subjects must match
 * neither branch, because each branch is strict. One object with three optional
 * ids would parse whichever ids it saw first and write a row whose subject is
 * whatever the spread order happened to be — the database's check constraint would
 * then refuse it at insert, after the eligibility work had already run.
 */
describe("review subject union", () => {
  const commission = {
    commission_id: "com_01M8SZEMCCCCCCCCCCCCCCCC",
    rating: 5,
    body: "The portrait arrived packed like a museum piece.",
  }

  test("a commission body parses and carries no order line", () => {
    const parsed = reviewSubmitBodySchema.parse(commission)
    assert.equal(parsed.commission_id, commission.commission_id)
    assert.equal("order_id" in parsed, false)
  })

  test("an order-line body parses and carries no commission", () => {
    const parsed = reviewSubmitBodySchema.parse(valid)
    assert.equal(parsed.line_item_id, valid.line_item_id)
    assert.equal("commission_id" in parsed, false)
  })

  test("naming both subjects matches neither branch", () => {
    const both = { ...valid, ...commission, rating: 5 }
    assert.equal(reviewSubmitBodySchema.safeParse(both).success, false)
  })

  test("naming neither subject is refused", () => {
    assert.equal(
      reviewSubmitBodySchema.safeParse({ rating: 5, body: commission.body }).success,
      false,
    )
  })

  test("the commission branch keeps the same rating and body bounds", () => {
    for (const rating of [0, 6, 4.5, "5"]) {
      assert.equal(
        reviewSubmitBodySchema.safeParse({ ...commission, rating }).success,
        false,
        `rating ${String(rating)} was accepted`,
      )
    }
    assert.equal(
      reviewSubmitBodySchema.safeParse({
        ...commission,
        body: "too short",
      }).success,
      false,
    )
  })
})

describe("review photos", () => {
  const photo = {
    position: 0,
    data: Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString("base64"),
    content_type: "image/jpeg",
    rights: true,
  }

  test("accepts a bounded photo with an explicit rights affirmation", () => {
    const parsed = reviewPhotoUploadSchema.parse(photo)
    assert.equal(parsed.position, 0)
    assert.equal(parsed.rights, true)
  })

  test("consent is required and cannot be defaulted", () => {
    assert.equal(reviewPhotoUploadSchema.safeParse({ ...photo, rights: undefined }).success, false)
    assert.equal(reviewPhotoUploadSchema.safeParse({ ...photo, rights: false }).success, false)
    assert.equal(reviewPhotoUploadSchema.safeParse({ ...photo, rights: "true" }).success, false)
  })

  test("the three slots are the only positions", () => {
    assert.equal(reviewPhotoUploadSchema.safeParse({ ...photo, position: 2 }).success, true)
    assert.equal(reviewPhotoUploadSchema.safeParse({ ...photo, position: 3 }).success, false)
    assert.equal(reviewPhotoUploadSchema.safeParse({ ...photo, position: -1 }).success, false)
    assert.equal(reviewPhotoUploadSchema.safeParse({ ...photo, position: 1.5 }).success, false)
  })

  test("refuses a payload that is not base64, and one over the byte ceiling", () => {
    assert.equal(reviewPhotoUploadSchema.safeParse({ ...photo, data: "not base64!" }).success, false)
    const ceiling = Math.ceil(REVIEW_PHOTO_LIMITS.bytes / 3) * 4 + 4
    // Assert the wiring, not the arithmetic: the schema's own maximum decodes to
    // the byte cap, so a future edit to the constant moves the boundary with it.
    assert.equal(
      reviewPhotoUploadSchema.safeParse({ ...photo, data: "A".repeat(ceiling) }).success,
      true,
    )
    assert.equal(
      reviewPhotoUploadSchema.safeParse({ ...photo, data: "A".repeat(ceiling + 4) }).success,
      false,
    )
  })

  test("refuses an undeclared field on a photo upload", () => {
    assert.equal(
      reviewPhotoUploadSchema.safeParse({ ...photo, published: true }).success,
      false,
    )
  })

  test("the magic bytes decide the type, not the claim", () => {
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00])
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
    const webp = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50])
    assert.equal(sniffImageType(jpeg), "image/jpeg")
    assert.equal(sniffImageType(png), "image/png")
    assert.equal(sniffImageType(webp), "image/webp")
    // RIFF that is not WebP (a WAV), a PDF, a GIF, and the empty buffer.
    const wav = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45])
    assert.equal(sniffImageType(wav), null)
    assert.equal(sniffImageType(Uint8Array.from([0x25, 0x50, 0x44, 0x46])), null)
    assert.equal(sniffImageType(Uint8Array.from([0x47, 0x49, 0x46, 0x38])), null)
    assert.equal(sniffImageType(new Uint8Array(0)), null)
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
