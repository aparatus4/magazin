import { z } from "zod"

import { QuoteOptionKeySchema } from "@forma/contracts/quote"

/**
 * The approved price book (§9.7 item 2577).
 *
 * This is the *server-owned commercial document* the estimate step reads: the
 * studio's rates, fixed fees, markup and the windows in which each version is
 * valid. It is configuration, not code — the same shape `QUOTE_CAPABILITIES_JSON`
 * uses for options — and it is deliberately empty in this checkout, because
 * every number in it is the owner's (the fill-in document is
 * `docs/pricing/chestionar-preturi-RO.md`). A blank book means nothing is
 * priced and every valid model lands in `review_required`.
 *
 * Two units are the owner's and are converted once, here:
 *
 * - **machine rate** is asked as lei per hour (`machine_rate_minor_per_hour`)
 *   and becomes `hourly / 3600` per second;
 * - **material price** is asked as lei per kilogram plus a density in g/cm³,
 *   and becomes `per_kg / 1000 × density` per cm³.
 *
 * Storing the owner's units rather than the derived ones is what keeps the
 * document answerable on paper — the questionnaire asks for exactly these two
 * figures and nothing else.
 */

export const QUOTE_PRICING_BOOK_SCHEMA_VERSION = 1

/**
 * The machine-time model, versioned so a snapshot can name how it was computed.
 *
 * `linear_v1`: `machine_seconds = volume_cm3 × machine_seconds_per_cm3`, then
 * scaled by the customer's knobs relative to the process's reference settings —
 * `infill_percent / infill_reference_percent` and
 * `layer_height_reference_mm / layer_height_mm`. Both factors are exactly 1 at
 * the reference, so a process that exposes neither knob is priced by volume
 * alone.
 *
 * A knob the customer actually chose but whose reference is `null` is a
 * *refusal*, not a guess: the document cannot answer that question, and
 * inventing a coefficient would be inventing the owner's machine.
 */
export const QUOTE_PRICING_ESTIMATOR_VERSION = "linear_v1"
export type QuotePricingEstimatorVersion =
  typeof QUOTE_PRICING_ESTIMATOR_VERSION

export const QuotePricingEstimatorSchema = z
  .object({
    estimator: z.literal(QUOTE_PRICING_ESTIMATOR_VERSION),
    machine_seconds_per_cm3: z.number().finite().positive().max(1_000_000),
    infill_reference_percent: z.number().finite().positive().max(100).nullable(),
    layer_height_reference_mm: z.number().finite().positive().max(10).nullable(),
  })
  .strict()
export type QuotePricingEstimator = z.infer<typeof QuotePricingEstimatorSchema>

export const QuoteMaterialPricingSchema = z
  .object({
    material_key: QuoteOptionKeySchema,
    price_minor_per_kilogram: z.number().int().nonnegative().max(100_000_000),
    density_g_per_cm3: z.number().finite().positive().max(30),
  })
  .strict()
export type QuoteMaterialPricing = z.infer<typeof QuoteMaterialPricingSchema>

export const QuoteProcessPricingSchema = z
  .object({
    process_key: QuoteOptionKeySchema,
    machine_rate_minor_per_hour: z.number().int().nonnegative().max(10_000_000),
    estimator: QuotePricingEstimatorSchema,
    /**
     * Materials nest under the process that offers them, exactly as the
     * capability document nests finishes under a material: the same key can
     * mean different things on different machines, and a flat registry would
     * price "resin" on an FDM printer.
     */
    materials: z.array(QuoteMaterialPricingSchema).min(1).max(24),
  })
  .strict()
export type QuoteProcessPricing = z.infer<typeof QuoteProcessPricingSchema>

export const QuotePricingRulesSchema = z
  .object({
    schema_version: z.literal(QUOTE_PRICING_BOOK_SCHEMA_VERSION),
    pricing_version: z.string().min(1).max(64),
    currency_code: z.string().regex(/^[a-z]{3}$/),
    /** UTC ISO-8601; the moment this version becomes the book's answer. */
    effective_from: z.string().datetime(),
    /** `null` means open-ended. A quote is never priced after this instant. */
    effective_to: z.string().datetime().nullable(),
    /** Charged once per order, never per piece. */
    setup_minor: z.number().int().nonnegative(),
    /** Per piece, added to the unit before the markup. */
    postprocess_minor: z.number().int().nonnegative(),
    /** The floor the *order total* may not fall below. */
    minimum_minor: z.number().int().nonnegative(),
    /** A markup over cost in basis points: `13000` is "cost + 30 %". */
    margin_bps: z.number().int().nonnegative().max(100_000),
    /** Ceiling for one order; the contract caps a quote at 100 pieces. */
    max_quantity: z.number().int().min(1).max(100),
    processes: z.array(QuoteProcessPricingSchema).min(1).max(12),
  })
  .strict()
export type QuotePricingRules = z.infer<typeof QuotePricingRulesSchema>

function hasUniqueKeys(items: readonly { key: string }[]): boolean {
  return new Set(items.map((item) => item.key)).size === items.length
}

function hasUniqueProcessKeys(processes: readonly { process_key: string }[]) {
  return (
    new Set(processes.map((process) => process.process_key)).size ===
    processes.length
  )
}

/**
 * The book of versions. Conversion re-runs the engine at the version a quote
 * was priced at (§8.7.3 G9), so an old version has to keep working after a
 * newer one is published — a single-document env would make every published
 * update un-recomputable.
 */
export const QuotePricingBookSchema = z
  .object({
    schema_version: z.literal(QUOTE_PRICING_BOOK_SCHEMA_VERSION),
    rules: z.array(QuotePricingRulesSchema).min(1).max(24),
  })
  .strict()
  .refine(
    (book) =>
      new Set(book.rules.map((rules) => rules.pricing_version)).size ===
      book.rules.length,
    "duplicate pricing_version",
  )
  .refine(
    (book) =>
      book.rules.every((rules) => hasUniqueProcessKeys(rules.processes)),
    "duplicate process key",
  )
  .refine(
    (book) =>
      book.rules.every((rules) =>
        rules.processes.every((process) => hasUniqueKeys(process.materials.map(
          (material) => ({ key: material.material_key }),
        ))),
      ),
    "duplicate material key inside a process",
  )
  .refine(
    (book) =>
      book.rules.every(
        (rules) =>
          rules.effective_to === null ||
          Date.parse(rules.effective_to) > Date.parse(rules.effective_from),
      ),
    "effective_to must be after effective_from",
  )
  .refine((book) => !hasOverlappingWindows(book.rules), "pricing windows overlap")
export type QuotePricingBook = z.infer<typeof QuotePricingBookSchema>

/**
 * Two versions in force at the same instant would price one model two ways.
 * Sorted by start, each window must close before the next opens.
 */
function hasOverlappingWindows(rules: readonly QuotePricingRules[]): boolean {
  const sorted = [...rules].sort(
    (left, right) =>
      Date.parse(left.effective_from) - Date.parse(right.effective_from),
  )
  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1]
    if (!previous) continue
    const previousEnd =
      previous.effective_to === null
        ? Number.POSITIVE_INFINITY
        : Date.parse(previous.effective_to)
    if (Date.parse(sorted[index]!.effective_from) < previousEnd) return true
  }
  return false
}
