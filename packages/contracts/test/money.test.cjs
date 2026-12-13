/**
 * The RON unit boundary (PLAN.md §11 D-73).
 *
 * These tests pin the *direction* of the conversion, not just the arithmetic:
 * the bug they replace was a snapshot in bani written straight into a Medusa
 * `unit_price`, so a test that only divides by 100 once would pass for the
 * one call site and miss the next. The round trip plus the explicit 100×
 * example is what a future edit has to keep true.
 */
const assert = require("node:assert/strict")
const { test, describe } = require("node:test")

const {
  MINOR_PER_MAJOR,
  RON_DECIMAL_DIGITS,
  toMedusaAmount,
  fromMedusaAmount,
} = require("../dist/money.js")

describe("the RON minor/major boundary", () => {
  test("the region's currency has two decimal digits", () => {
    assert.equal(RON_DECIMAL_DIGITS, 2)
    assert.equal(MINOR_PER_MAJOR, 100)
  })

  test("an accepted quote total becomes a Medusa major-unit amount", () => {
    // 111.00 RON accepted, 11100 bani stored — the amount Medusa must see.
    assert.equal(toMedusaAmount(11100), 111)
    assert.equal(toMedusaAmount(6100), 61)
    assert.equal(toMedusaAmount(1), 0.01)
    assert.equal(toMedusaAmount(0), 0)
  })

  test("a Medusa amount becomes bani, including a fractional tax split", () => {
    assert.equal(fromMedusaAmount(111), 11100)
    assert.equal(fromMedusaAmount("61.00"), 6100)
    // 21 % VAT inside a 75,500 bani tax-inclusive line.
    assert.equal(fromMedusaAmount(623.9669421487603), 62397)
    // The query graph returns Medusa's BigNumber, not a number.
    assert.equal(fromMedusaAmount({ valueOf: () => "61.00" }), 6100)
  })

  test("a snapshot written without the boundary is 100× the price", () => {
    // What the defect did: `unit_price: 6100` meant 6,100.00 RON.
    assert.equal(fromMedusaAmount(6100), 610000)
    assert.equal(toMedusaAmount(6100), 61)
  })

  test("the round trip is exact for whole bani", () => {
    for (const minor of [0, 1, 99, 100, 11100, 26214400, 4294967295]) {
      assert.equal(fromMedusaAmount(toMedusaAmount(minor)), minor)
    }
  })

  test("a fractional ban is refused where it would be written", () => {
    assert.throws(() => toMedusaAmount(111.5), TypeError)
    assert.throws(() => toMedusaAmount(Number.NaN), TypeError)
    assert.throws(() => toMedusaAmount(Number.POSITIVE_INFINITY), TypeError)
  })

  test("a non-finite Medusa amount is refused where it would be read", () => {
    assert.throws(() => fromMedusaAmount("not-a-number"), TypeError)
    assert.throws(() => fromMedusaAmount(Number.NaN), TypeError)
  })
})
