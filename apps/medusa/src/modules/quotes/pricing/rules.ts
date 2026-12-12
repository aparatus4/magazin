import Decimal from "decimal.js"

import type { QuotePricingBook } from "./rules.schema"
import {
  QuotePricingBookSchema,
  type QuoteMaterialPricing,
  type QuotePricingRules,
  type QuoteProcessPricing,
} from "./rules.schema"

/**
 * Reading the approved price book (§9.7 item 2577).
 *
 * The document lives in `QUOTE_PRICING_RULES_JSON` — the same env-as-document
 * pattern `QUOTE_CAPABILITIES_JSON` uses for options — and is validated on
 * every read by the strict schema. The raw string is the cache key, so a
 * deployment that swaps the book gets a fresh parse without a restart and two
 * processes cannot disagree.
 *
 * Nothing here invents a rate. An absent or malformed book answers a coded
 * failure, and the estimate step turns that into `review_required`; a human
 * prices the quote, which is the honest state until the owner signs the
 * questionnaire.
 */

export const QUOTE_PRICING_BOOK_ENV = "QUOTE_PRICING_RULES_JSON"

export type QuotePricingBookCode =
  | "PRICING_RULES_NOT_CONFIGURED"
  | "PRICING_RULES_INVALID"

export type QuotePricingBookLoad =
  | { ok: true; book: QuotePricingBook }
  | { ok: false; code: QuotePricingBookCode; detail: string | null }

let cached: { raw: string; book: QuotePricingBook } | null = null

export function loadQuotePricingBook(
  source: NodeJS.ProcessEnv = process.env,
): QuotePricingBookLoad {
  const raw = source[QUOTE_PRICING_BOOK_ENV]?.trim()
  if (!raw) return { ok: false, code: "PRICING_RULES_NOT_CONFIGURED", detail: null }
  if (cached?.raw === raw) return { ok: true, book: cached.book }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // Never echo the document: it carries the studio's commercial rates.
    return { ok: false, code: "PRICING_RULES_INVALID", detail: "not json" }
  }

  const result = QuotePricingBookSchema.safeParse(parsed)
  if (!result.success) {
    return {
      ok: false,
      code: "PRICING_RULES_INVALID",
      // Paths and messages only — never the offending value.
      detail: result.error.issues
        .map((issue) => `${issue.path.join(".")} ${issue.message}`)
        .join("; "),
    }
  }

  cached = { raw, book: result.data }
  return { ok: true, book: result.data }
}

/** Test seam: forget the memoised book. */
export function clearQuotePricingBookCache(): void {
  cached = null
}

/**
 * The version in force at `at`, or `null` when no window covers that instant.
 *
 * `at` is a parameter, never `new Date()` inside: a price that depends on a
 * hidden clock read is a price nobody can reproduce, and conversion has to ask
 * the same question about a past moment (§8.7.3 G9). Windows are proven
 * non-overlapping by the schema, so the answer is unambiguous.
 */
export function resolveActiveRules(
  book: QuotePricingBook,
  at: Date,
): QuotePricingRules | null {
  const instant = at.getTime()
  let active: QuotePricingRules | null = null
  for (const rules of book.rules) {
    const from = Date.parse(rules.effective_from)
    const to = rules.effective_to === null ? Number.POSITIVE_INFINITY : Date.parse(rules.effective_to)
    if (from > instant || instant >= to) continue
    if (!active || Date.parse(rules.effective_from) > Date.parse(active.effective_from)) {
      active = rules
    }
  }
  return active
}

/** The version a snapshot names, for recomputation at conversion. */
export function findRulesByVersion(
  book: QuotePricingBook,
  pricingVersion: string,
): QuotePricingRules | null {
  return book.rules.find((rules) => rules.pricing_version === pricingVersion) ?? null
}

export function findProcessPricing(
  rules: QuotePricingRules,
  processKey: string,
): QuoteProcessPricing | null {
  return rules.processes.find((process) => process.process_key === processKey) ?? null
}

export function findMaterialPricing(
  process: QuoteProcessPricing,
  materialKey: string,
): QuoteMaterialPricing | null {
  return process.materials.find((material) => material.material_key === materialKey) ?? null
}

/**
 * Lei per hour → minor units per second, exactly.
 *
 * Kept as a Decimal rather than a rounded integer: `3000 / 3600` is 0.8333
 * bani per second, and rounding that to 1 first would overprice every part by
 * a fifth. The snapshot stores this rate as a finite number, and the money is
 * rounded once, at the component.
 */
export function deriveMachineRateMinorPerSecond(
  process: QuoteProcessPricing,
): Decimal {
  return new Decimal(process.machine_rate_minor_per_hour).dividedBy(3600)
}

/**
 * Lei per kilogram plus density → minor units per cubic centimetre, exactly.
 *
 * `per_kg / 1000` is the price of a gram; multiplied by g/cm³ it is the price
 * of a cubic centimetre. Both figures are what the owner can read off an
 * invoice, and the conversion happens once, here.
 */
export function deriveMaterialRateMinorPerCm3(
  material: QuoteMaterialPricing,
): Decimal {
  return new Decimal(material.price_minor_per_kilogram)
    .dividedBy(1000)
    .times(material.density_g_per_cm3)
}
