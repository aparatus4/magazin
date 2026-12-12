import type { QuotePriceSnapshot } from "./types"

/**
 * The price form's arithmetic (§9.7 item 2573's documented formula).
 *
 * This is a **calculator for staff input**, not the pricing engine. Item 2573
 * owns the approved rate book and computes an estimate server-side; until that
 * exists every quote is reviewed and priced by a person, and this helper only
 * spares them the arithmetic while showing exactly which integers the snapshot
 * will carry. Every component is an integer in minor units, and the same
 * `ceil_each_component_then_total` rounding the contract names is applied here,
 * so the stored snapshot and the preview cannot disagree.
 */

export type QuotePriceInputs = {
  pricing_version: string
  currency_code: string
  quantity: number
  volume_cm3: number
  machine_seconds: number
  material_rate_minor_per_cm3: number
  machine_rate_minor_per_second: number
  setup_minor: number
  postprocess_minor: number
  minimum_minor: number
  margin_bps: number
}

export type ComputedQuotePrice = {
  snapshot: QuotePriceSnapshot
  /** The minimum charge raised the unit price; shown so staff see why. */
  minimum_applied: boolean
}

function ceil(value: number): number {
  // `Math.ceil(-1e-9)` is `-0`, and `Intl.NumberFormat` renders negative zero as
  // "-0,00 RON" — an empty form must show 0.00, not a negative zero.
  const result = Math.ceil(value - 1e-9)
  return result === 0 ? 0 : result
}

export function computeQuoteSnapshot(
  input: QuotePriceInputs,
): ComputedQuotePrice {
  const material_minor = ceil(
    input.volume_cm3 * input.material_rate_minor_per_cm3,
  )
  const machine_minor = ceil(
    input.machine_seconds * input.machine_rate_minor_per_second,
  )
  // The setup fee is per *order* (`docs/pricing/chestionar-preturi-RO.md`), so
  // it sits outside the per-piece base: inside it, `unit × quantity` would
  // charge the preparation fee once per piece. This is the same placement the
  // server's `applyQuoteMoneyFormula` uses, and the server refuses a snapshot
  // whose arithmetic does not reproduce.
  const base_minor = material_minor + machine_minor + input.postprocess_minor

  const unit_minor = ceil((base_minor * input.margin_bps) / 10_000)

  // The floor is on the order, not the unit: a three-piece order must not pay
  // three minimums.
  const subtotal = input.setup_minor + unit_minor * input.quantity
  const minimum_applied = subtotal < input.minimum_minor
  const total_minor = minimum_applied ? input.minimum_minor : subtotal

  return {
    minimum_applied,
    snapshot: {
      schema_version: 1,
      pricing_version: input.pricing_version,
      currency_code: input.currency_code,
      quantity: input.quantity,
      volume_cm3: input.volume_cm3,
      machine_seconds: input.machine_seconds,
      material_rate_minor_per_cm3: input.material_rate_minor_per_cm3,
      machine_rate_minor_per_second: input.machine_rate_minor_per_second,
      unit_minor,
      total_minor,
      setup_minor: input.setup_minor,
      material_minor,
      machine_minor,
      postprocess_minor: input.postprocess_minor,
      minimum_minor: input.minimum_minor,
      margin_bps: input.margin_bps,
      rounding: "ceil_each_component_then_total",
    },
  }
}
