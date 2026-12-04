import { computeQuoteSnapshot, type QuotePriceInputs } from "../quote-pricing"
import { MONEY_CASES } from "../../../modules/quotes/pricing/__tests__/fixtures/money-cases"

/**
 * The price form's calculator (§9.7 item 2577).
 *
 * These pin the documented formula and the two failures the browser pass found:
 * an untouched form must show 0.00 rather than a negative zero, and a minimum
 * charge must be respected by the total.
 *
 * The arithmetic is the *server's*: `setup_minor` is charged once per order (it
 * is outside the per-piece base) and `minimum_minor` floors the order total.
 * `MONEY_CASES` is shared with the engine's spec, so a change to either side
 * fails the other instead of shipping a preview the API refuses with
 * `INVALID_PRICE_SNAPSHOT`.
 */

const base: QuotePriceInputs = {
  pricing_version: "test.1",
  currency_code: "ron",
  quantity: 2,
  volume_cm3: 10,
  machine_seconds: 3600,
  material_rate_minor_per_cm3: 2500,
  machine_rate_minor_per_second: 100,
  setup_minor: 5000,
  postprocess_minor: 0,
  minimum_minor: 0,
  margin_bps: 10_000,
}

describe("computeQuoteSnapshot", () => {
  it.each(MONEY_CASES)("agrees with the engine: $name", ({ input, expected }) => {
    const { snapshot, minimum_applied } = computeQuoteSnapshot({
      ...input,
      pricing_version: "test.1",
      currency_code: "ron",
    })
    expect(snapshot.material_minor).toBe(expected.material_minor)
    expect(snapshot.machine_minor).toBe(expected.machine_minor)
    expect(snapshot.unit_minor).toBe(expected.unit_minor)
    expect(snapshot.total_minor).toBe(expected.total_minor)
    expect(minimum_applied).toBe(expected.minimum_applied)
    expect(snapshot.rounding).toBe("ceil_each_component_then_total")
  })

  it("never emits a negative zero from an untouched form", () => {
    const { snapshot } = computeQuoteSnapshot({
      ...base,
      volume_cm3: 0,
      machine_seconds: 0,
      setup_minor: 0,
      material_rate_minor_per_cm3: 0,
      machine_rate_minor_per_second: 0,
    })
    expect(Object.is(snapshot.material_minor, -0)).toBe(false)
    expect(snapshot.material_minor).toBe(0)
    expect(snapshot.machine_minor).toBe(0)
    expect(snapshot.unit_minor).toBe(0)
  })

  it("charges the setup fee once, not once per piece", () => {
    const one = computeQuoteSnapshot({ ...base, quantity: 1 })
    const four = computeQuoteSnapshot({ ...base, quantity: 4 })
    expect(one.snapshot.total_minor).toBe(5_000 + 385_000)
    expect(four.snapshot.total_minor).toBe(5_000 + 4 * 385_000)
  })

  it("floors the order total rather than the unit price", () => {
    const cheap = computeQuoteSnapshot({
      ...base,
      volume_cm3: 0,
      machine_seconds: 0,
      setup_minor: 1_000,
      minimum_minor: 100_000,
      quantity: 3,
    })
    expect(cheap.minimum_applied).toBe(true)
    expect(cheap.snapshot.unit_minor).toBe(0)
    // One minimum for the order — not three.
    expect(cheap.snapshot.total_minor).toBe(100_000)
  })

  it("ceils each component before summing, never after", () => {
    const { snapshot } = computeQuoteSnapshot({
      ...base,
      quantity: 1,
      volume_cm3: 10.1,
      material_rate_minor_per_cm3: 1,
      machine_seconds: 1.1,
      machine_rate_minor_per_second: 1,
      setup_minor: 0,
      margin_bps: 10_000,
    })
    expect(snapshot.material_minor).toBe(11)
    expect(snapshot.machine_minor).toBe(2)
    expect(snapshot.unit_minor).toBe(13)
  })
})
