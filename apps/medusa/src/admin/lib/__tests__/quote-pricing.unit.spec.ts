import { computeQuoteSnapshot, type QuotePriceInputs } from "../quote-pricing"

/**
 * The price form's calculator (§9.7 item 2577).
 *
 * These pin the documented formula and the two failures the browser pass found:
 * an untouched form must show 0.00 rather than a negative zero, and a minimum
 * charge must raise the unit price so the total respects it.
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
  it("applies the documented formula in integer minor units", () => {
    const { snapshot, minimum_applied } = computeQuoteSnapshot(base)
    expect(minimum_applied).toBe(false)
    expect(snapshot.material_minor).toBe(25_000)
    expect(snapshot.machine_minor).toBe(360_000)
    // 5,000 setup + 25,000 material + 360,000 machine, at a 100% margin.
    expect(snapshot.unit_minor).toBe(390_000)
    expect(snapshot.total_minor).toBe(780_000)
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

  it("raises the unit price when the minimum charge binds", () => {
    const { snapshot, minimum_applied } = computeQuoteSnapshot({
      ...base,
      quantity: 2,
      minimum_minor: 100_000,
    })
    expect(minimum_applied).toBe(false)
    // 100,000 / 2 = 50,000 per unit; the computed 390,000 is already higher.
    expect(snapshot.unit_minor).toBe(390_000)

    const cheap = computeQuoteSnapshot({
      ...base,
      volume_cm3: 0,
      machine_seconds: 0,
      setup_minor: 1_000,
      minimum_minor: 100_000,
    })
    expect(cheap.minimum_applied).toBe(true)
    expect(cheap.snapshot.unit_minor).toBe(50_000)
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
