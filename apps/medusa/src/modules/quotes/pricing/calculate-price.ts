import Decimal from "decimal.js"

import {
  QuotePriceSnapshotSchema,
  type QuotePriceSnapshot,
  type QuoteProcessCapability,
} from "@forma/contracts/quote"

import {
  deriveMachineRateMinorPerSecond,
  deriveMaterialRateMinorPerCm3,
  findMaterialPricing,
  findProcessPricing,
} from "./rules"
import type { QuotePricingEstimator, QuotePricingRules } from "./rules.schema"

/**
 * The pricing engine (§9.7 item 2577).
 *
 * Pure on purpose: the inputs are a quote, the capability document's resolved
 * process and the approved rules; the output is either a snapshot or a coded
 * refusal. Nothing here reads the clock, the environment, the database or the
 * client — so the same numbers in give the same snapshot out, in a workflow, in
 * a verifier and in a unit test.
 *
 * ## The money, exactly
 *
 * The plan's formula is applied with Decimal at every step and rounded **once
 * per component**, which is what `rounding: "ceil_each_component_then_total"`
 * names in the contract:
 *
 * 1. `volume_cm3 = volume_mm3 / 1000`
 * 2. `material_minor = ceil(volume_cm3 × material_rate_minor_per_cm3)`
 * 3. `machine_minor = ceil(machine_seconds × machine_rate_minor_per_second)`
 * 4. `base_minor = material_minor + machine_minor + postprocess_minor`
 * 5. `unit_minor = ceil(base_minor × margin_bps / 10000)`
 * 6. `total_minor = max(setup_minor + unit_minor × quantity, minimum_minor)`
 *
 * Two placements are deliberate and were settled against the owner's document
 * (`docs/pricing/chestionar-preturi-RO.md`), which asks for the setup fee
 * **once per order** and the minimum as **per order** as well:
 *
 * - `setup_minor` is *outside* `base_minor`. Inside it, `unit × quantity`
 *   would charge the preparation fee once per piece — the plan's original
 *   formula did exactly that, and the questionnaire's own wording contradicts
 *   it.
 * - `minimum_minor` floors the *total*, not the unit price. A floor on the
 *   unit would charge a three-piece order three minimums.
 *
 * `margin_bps` is a markup over cost, so `13000` means "cost + 30 %"
 * (`× 1.3`), never `× 0.3`. The questionnaire asks for the markup and says so
 * on the same row, so the owner's number and this conversion cannot drift.
 */

/* ------------------------------------------------------------------------- *
 * Machine time
 * ------------------------------------------------------------------------- */

/**
 * `linear_v1`: volume throughput at the process's reference settings, scaled by
 * the customer's knobs relative to those settings.
 *
 * A factor is exactly 1 at the reference, so a process that exposes neither
 * knob is priced by volume alone. A knob the customer *did* choose while the
 * document has no reference for it is `ESTIMATOR_INCOMPLETE` — the honest
 * answer, because the alternative is inventing the machine.
 */
function estimateMachineSeconds(
  estimator: QuotePricingEstimator,
  input: {
    volume_cm3: Decimal
    infill_percent: number | null
    layer_height_mm: number | null
  },
): Decimal | "ESTIMATOR_INCOMPLETE" {
  let seconds = input.volume_cm3.times(estimator.machine_seconds_per_cm3)

  if (input.infill_percent !== null) {
    if (estimator.infill_reference_percent === null) return "ESTIMATOR_INCOMPLETE"
    seconds = seconds.times(input.infill_percent).dividedBy(
      estimator.infill_reference_percent,
    )
  }

  if (input.layer_height_mm !== null) {
    if (estimator.layer_height_reference_mm === null) return "ESTIMATOR_INCOMPLETE"
    seconds = seconds.times(estimator.layer_height_reference_mm).dividedBy(
      input.layer_height_mm,
    )
  }

  return seconds
}

/* ------------------------------------------------------------------------- *
 * Refusals
 * ------------------------------------------------------------------------- */

/**
 * Every reason the engine declines to quote, as a closed vocabulary.
 *
 * These land on the quote's review event, so they are read by staff and by
 * `verify:quote-engine`; each code names a condition a person can act on and
 * none of them names a rate.
 */
export const QUOTE_PRICE_REFUSAL_CODES = [
  "RULES_CURRENCY_MISMATCH",
  "PROCESS_NOT_PRICED",
  "MATERIAL_NOT_PRICED",
  "QUANTITY_OUT_OF_RANGE",
  "INVALID_GEOMETRY",
  "BUILD_ENVELOPE_EXCEEDED",
  "ESTIMATOR_INCOMPLETE",
  "ZERO_PRICE",
] as const
export type QuotePriceRefusalCode = (typeof QUOTE_PRICE_REFUSAL_CODES)[number]

/* ------------------------------------------------------------------------- *
 * Inputs and result
 * ------------------------------------------------------------------------- */

export type QuotePricingInput = {
  /** The quote's currency; the rules must price in the same one. */
  currency_code: string
  quantity: number
  /**
   * The capability document's entry for the quote's process — the engine reads
   * the envelope and the knob intervals from the same document the storefront
   * renders, so a build that does not fit is caught here rather than promised
   * by the form.
   */
  process: QuoteProcessCapability
  material_key: string
  infill_percent: number | null
  layer_height_mm: number | null
  /** Measured by the parser, never by the client (§8.7.4 E4). */
  volume_mm3: number
  bounds_mm: { x: number; y: number; z: number } | null
}

export type QuotePriceResult =
  | {
      ok: true
      snapshot: QuotePriceSnapshot
      machine_seconds: number
      /** The order total was raised by `minimum_minor`; staff see why. */
      minimum_applied: boolean
    }
  | { ok: false; code: QuotePriceRefusalCode }

/**
 * The engine's inputs once a volume is already measured in cm³.
 *
 * This is what the snapshot carries, so it is also what conversion-time
 * revalidation can rebuild without the parser's bounds — see
 * `calculateQuotePriceFromVolume`.
 */
export type QuoteVolumePricingInput = {
  currency_code: string
  quantity: number
  process_key: string
  material_key: string
  infill_percent: number | null
  layer_height_mm: number | null
  volume_cm3: number
}

/* ------------------------------------------------------------------------- *
 * The formula, shared by the engine and by snapshot re-verification
 * ------------------------------------------------------------------------- */

export type QuoteMoneyComponents = {
  setup_minor: number
  material_minor: number
  machine_minor: number
  postprocess_minor: number
  minimum_minor: number
  margin_bps: number
  quantity: number
}

export type QuoteMoneyResult = {
  unit_minor: number
  total_minor: number
  minimum_applied: boolean
}

/**
 * Steps 4–6 of the formula, in integer minor units.
 *
 * Exported because every place that shows a price must use this arithmetic and
 * not a copy of it: the staff board's calculator, the engine, and the
 * conversion-time recomputation. Two implementations is how a preview and a
 * charge disagree by a ban.
 */
export function applyQuoteMoneyFormula(
  components: QuoteMoneyComponents,
): QuoteMoneyResult {
  const base = new Decimal(components.material_minor)
    .plus(components.machine_minor)
    .plus(components.postprocess_minor)
  const unitMinor = base
    .times(components.margin_bps)
    .dividedBy(10_000)
    .ceil()
  const unit_minor = unitMinor.toNumber()

  const subtotal = new Decimal(components.setup_minor).plus(
    unitMinor.times(components.quantity),
  )
  const minimum_applied = subtotal.lessThan(components.minimum_minor)
  const total_minor = minimum_applied
    ? components.minimum_minor
    : subtotal.toNumber()

  return { unit_minor, total_minor, minimum_applied }
}

/* ------------------------------------------------------------------------- *
 * The engine
 * ------------------------------------------------------------------------- */

function isFinitePositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
}

function fitsEnvelope(
  bounds: { x: number; y: number; z: number } | null,
  process: QuoteProcessCapability,
): boolean {
  if (!bounds) return false
  const envelope = process.build_envelope_mm
  return (
    bounds.x <= envelope.x_mm &&
    bounds.y <= envelope.y_mm &&
    bounds.z <= envelope.z_mm
  )
}

export function calculateQuotePrice(
  input: QuotePricingInput,
  rules: QuotePricingRules,
): QuotePriceResult {
  if (rules.currency_code !== input.currency_code) {
    return { ok: false, code: "RULES_CURRENCY_MISMATCH" }
  }
  if (!Number.isInteger(input.quantity) || input.quantity < 1) {
    return { ok: false, code: "QUANTITY_OUT_OF_RANGE" }
  }
  if (input.quantity > rules.max_quantity) {
    return { ok: false, code: "QUANTITY_OUT_OF_RANGE" }
  }
  if (!isFinitePositive(input.volume_mm3)) {
    return { ok: false, code: "INVALID_GEOMETRY" }
  }
  if (!fitsEnvelope(input.bounds_mm, input.process)) {
    return { ok: false, code: "BUILD_ENVELOPE_EXCEEDED" }
  }

  return calculateQuotePriceFromVolume(
    {
      currency_code: input.currency_code,
      quantity: input.quantity,
      process_key: input.process.key,
      material_key: input.material_key,
      infill_percent: input.infill_percent,
      layer_height_mm: input.layer_height_mm,
      /**
       * The snapshot's own number is what gets priced, not the raw millimetre
       * volume: rounding the intermediate to a double here is what makes a
       * later recomputation from `snapshot.volume_cm3` **bit-identical**
       * instead of merely close, and a drift check that fires on the last bit
       * of a float would be a false refusal at a customer's checkout.
       */
      volume_cm3: new Decimal(input.volume_mm3).dividedBy(1000).toNumber(),
    },
    rules,
  )
}

/**
 * The engine's core, from a measured volume.
 *
 * Split out so conversion-time revalidation (§9.7 item 2596) runs *the same*
 * arithmetic as pricing rather than a second implementation of it: the stored
 * snapshot carries `volume_cm3`, and the rules book carries everything else, so
 * a re-run here either reproduces the accepted price exactly or the price
 * moved.
 *
 * It deliberately does not check the build envelope: that lives in the
 * capability document, not the price book, and it was checked when the quote
 * was priced.
 */
export function calculateQuotePriceFromVolume(
  input: QuoteVolumePricingInput,
  rules: QuotePricingRules,
): QuotePriceResult {
  if (rules.currency_code !== input.currency_code) {
    return { ok: false, code: "RULES_CURRENCY_MISMATCH" }
  }
  if (!Number.isInteger(input.quantity) || input.quantity < 1) {
    return { ok: false, code: "QUANTITY_OUT_OF_RANGE" }
  }
  if (input.quantity > rules.max_quantity) {
    return { ok: false, code: "QUANTITY_OUT_OF_RANGE" }
  }
  if (!isFinitePositive(input.volume_cm3)) {
    return { ok: false, code: "INVALID_GEOMETRY" }
  }

  const processPricing = findProcessPricing(rules, input.process_key)
  if (!processPricing) return { ok: false, code: "PROCESS_NOT_PRICED" }
  const materialPricing = findMaterialPricing(processPricing, input.material_key)
  if (!materialPricing) return { ok: false, code: "MATERIAL_NOT_PRICED" }

  const volumeCm3 = new Decimal(input.volume_cm3)
  const machineSeconds = estimateMachineSeconds(processPricing.estimator, {
    volume_cm3: volumeCm3,
    infill_percent: input.infill_percent,
    layer_height_mm: input.layer_height_mm,
  })
  if (machineSeconds === "ESTIMATOR_INCOMPLETE") {
    return { ok: false, code: "ESTIMATOR_INCOMPLETE" }
  }

  const materialRate = deriveMaterialRateMinorPerCm3(materialPricing)
  const machineRate = deriveMachineRateMinorPerSecond(processPricing)

  const material_minor = volumeCm3.times(materialRate).ceil().toNumber()
  const machine_minor = machineSeconds.times(machineRate).ceil().toNumber()

  const money = applyQuoteMoneyFormula({
    setup_minor: rules.setup_minor,
    material_minor,
    machine_minor,
    postprocess_minor: rules.postprocess_minor,
    minimum_minor: rules.minimum_minor,
    margin_bps: rules.margin_bps,
    quantity: input.quantity,
  })

  // A rate book of zeros prices nothing. The contract requires a positive unit
  // and total, so refusing here says "the book is incomplete" rather than
  // handing the customer a free object.
  if (money.unit_minor <= 0 || money.total_minor <= 0) {
    return { ok: false, code: "ZERO_PRICE" }
  }

  const snapshot: QuotePriceSnapshot = {
    schema_version: 1,
    pricing_version: rules.pricing_version,
    currency_code: rules.currency_code,
    quantity: input.quantity,
    volume_cm3: volumeCm3.toNumber(),
    machine_seconds: machineSeconds.toNumber(),
    material_rate_minor_per_cm3: materialRate.toNumber(),
    machine_rate_minor_per_second: machineRate.toNumber(),
    unit_minor: money.unit_minor,
    total_minor: money.total_minor,
    setup_minor: rules.setup_minor,
    material_minor,
    machine_minor,
    postprocess_minor: rules.postprocess_minor,
    minimum_minor: rules.minimum_minor,
    margin_bps: rules.margin_bps,
    rounding: "ceil_each_component_then_total",
  }

  // The snapshot is the thing a customer accepts; it is parsed by the same
  // strict schema the API validates, so an engine bug is a coded refusal and
  // never a row that fails later at checkout.
  const parsed = QuotePriceSnapshotSchema.safeParse(snapshot)
  if (!parsed.success) return { ok: false, code: "ZERO_PRICE" }

  return {
    ok: true,
    snapshot: parsed.data,
    machine_seconds: snapshot.machine_seconds,
    minimum_applied: money.minimum_applied,
  }
}

/**
 * Does an accepted price still exist in the book it names?
 *
 * This is the §9.7 item 2596 gate, and it is deliberately a *recomputation*
 * rather than a comparison of stored numbers: the rates, fees, markup and
 * estimator all live in the book, so a book edited in place, a version deleted
 * while a quote still names it, or a formula change under a live version each
 * change what comes out even though the snapshot still reproduces itself.
 *
 * `null` means "reproduced exactly"; anything else is a coded reason the caller
 * refuses with. The measurement (`volume_cm3`) is taken from the snapshot
 * because it is the measurement the customer's price was built from, and the
 * engine's own pricing path stores the same double, so equality is exact.
 */
export function quotePriceDrift(
  snapshot: QuotePriceSnapshot,
  input: { process_key: string; material_key: string; infill_percent: number | null; layer_height_mm: number | null },
  rules: QuotePricingRules,
): QuotePriceRefusalCode | "PRICE_DRIFT" | null {
  const recomputed = calculateQuotePriceFromVolume(
    {
      currency_code: snapshot.currency_code,
      quantity: snapshot.quantity,
      process_key: input.process_key,
      material_key: input.material_key,
      infill_percent: input.infill_percent,
      layer_height_mm: input.layer_height_mm,
      volume_cm3: snapshot.volume_cm3,
    },
    rules,
  )
  if (!recomputed.ok) return recomputed.code

  const next = recomputed.snapshot
  const same =
    next.material_minor === snapshot.material_minor &&
    next.machine_minor === snapshot.machine_minor &&
    next.unit_minor === snapshot.unit_minor &&
    next.total_minor === snapshot.total_minor &&
    next.setup_minor === snapshot.setup_minor &&
    next.postprocess_minor === snapshot.postprocess_minor &&
    next.minimum_minor === snapshot.minimum_minor &&
    next.margin_bps === snapshot.margin_bps
  return same ? null : "PRICE_DRIFT"
}

/* ------------------------------------------------------------------------- *
 * Re-verification
 * ------------------------------------------------------------------------- */

/**
 * Does a stored snapshot still equal what the formula says?
 *
 * Cheap, deterministic and independent of the rules book: every rate and every
 * component the sum was built from travels inside the snapshot, so a snapshot
 * whose `total_minor` was edited by hand, a rounding was applied twice, or a
 * reviewer's calculator used a different placement is refused here.
 *
 * Used by `applyQuotePrice` (a staff price is arithmetic, not free text) and by
 * the conversion path in §8.7.3 G9.
 */
export function verifyQuoteSnapshot(snapshot: QuotePriceSnapshot): boolean {
  const volumeCm3 = new Decimal(snapshot.volume_cm3)
  const material_minor = volumeCm3
    .times(snapshot.material_rate_minor_per_cm3)
    .ceil()
    .toNumber()
  if (material_minor !== snapshot.material_minor) return false

  const machine_minor = new Decimal(snapshot.machine_seconds)
    .times(snapshot.machine_rate_minor_per_second)
    .ceil()
    .toNumber()
  if (machine_minor !== snapshot.machine_minor) return false

  const money = applyQuoteMoneyFormula({
    setup_minor: snapshot.setup_minor,
    material_minor,
    machine_minor,
    postprocess_minor: snapshot.postprocess_minor,
    minimum_minor: snapshot.minimum_minor,
    margin_bps: snapshot.margin_bps,
    quantity: snapshot.quantity,
  })
  return money.unit_minor === snapshot.unit_minor && money.total_minor === snapshot.total_minor
}
