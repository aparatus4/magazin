/**
 * The one arithmetic both sides must agree on.
 *
 * The staff board previews a price in the browser and the server stores it; if
 * their sums differ by a ban, the board's own acceptance (`INVALID_PRICE_SNAPSHOT`)
 * rejects what the person just typed. The engine's spec and the board's spec
 * therefore read *these* cases, so a change to either arithmetic fails on the
 * other side instead of shipping.
 *
 * Test data only: none of these numbers is a rate the studio charges.
 */
export type MoneyCase = {
  name: string
  input: {
    volume_cm3: number
    material_rate_minor_per_cm3: number
    machine_seconds: number
    machine_rate_minor_per_second: number
    setup_minor: number
    postprocess_minor: number
    minimum_minor: number
    margin_bps: number
    quantity: number
  }
  expected: {
    material_minor: number
    machine_minor: number
    unit_minor: number
    total_minor: number
    minimum_applied: boolean
  }
}

export const MONEY_CASES: MoneyCase[] = [
  {
    // The setup fee is charged once, not once per piece: 5,000 + 2 × 385,000.
    name: "setup is per order",
    input: {
      volume_cm3: 10,
      material_rate_minor_per_cm3: 2500,
      machine_seconds: 3600,
      machine_rate_minor_per_second: 100,
      setup_minor: 5000,
      postprocess_minor: 0,
      minimum_minor: 0,
      margin_bps: 10_000,
      quantity: 2,
    },
    expected: {
      material_minor: 25_000,
      machine_minor: 360_000,
      unit_minor: 385_000,
      total_minor: 775_000,
      minimum_applied: false,
    },
  },
  {
    // The floor is on the order, not on the unit: one minimum, not two.
    name: "minimum floors the order",
    input: {
      volume_cm3: 10,
      material_rate_minor_per_cm3: 2500,
      machine_seconds: 3600,
      machine_rate_minor_per_second: 100,
      setup_minor: 5000,
      postprocess_minor: 0,
      minimum_minor: 900_000,
      margin_bps: 10_000,
      quantity: 2,
    },
    expected: {
      material_minor: 25_000,
      machine_minor: 360_000,
      unit_minor: 385_000,
      total_minor: 900_000,
      minimum_applied: true,
    },
  },
  {
    // `margin_bps` is a markup: 13000 means cost × 1.3, not cost × 0.3.
    name: "margin is a markup over cost",
    input: {
      volume_cm3: 10,
      material_rate_minor_per_cm3: 2500,
      machine_seconds: 3600,
      machine_rate_minor_per_second: 100,
      setup_minor: 5000,
      postprocess_minor: 0,
      minimum_minor: 0,
      margin_bps: 13_000,
      quantity: 3,
    },
    expected: {
      material_minor: 25_000,
      machine_minor: 360_000,
      unit_minor: 500_500,
      total_minor: 1_506_500,
      minimum_applied: false,
    },
  },
]
