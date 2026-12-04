/**
 * The quote pricing engine (§9.7 item 2577).
 *
 * `rules.schema.ts` — the approved price book's shape (the owner's document).
 * `rules.ts` — reading it, resolving the version in force, and the two unit
 * conversions (lei/hour → per second, lei/kg + density → per cm³).
 * `calculate-price.ts` — the pure arithmetic, the review-refusal vocabulary and
 * snapshot re-verification.
 *
 * Nothing in this directory reads the database, the clock from inside a
 * calculation, or the client's numbers. A quote is priced only when a valid,
 * in-force book exists; otherwise the estimate step routes it to a person.
 */

export {
  QUOTE_PRICING_BOOK_SCHEMA_VERSION,
  QUOTE_PRICING_ESTIMATOR_VERSION,
  QuotePricingBookSchema,
  QuotePricingEstimatorSchema,
  QuotePricingRulesSchema,
  QuoteMaterialPricingSchema,
  QuoteProcessPricingSchema,
  type QuotePricingBook,
  type QuotePricingEstimator,
  type QuotePricingEstimatorVersion,
  type QuotePricingRules,
  type QuoteMaterialPricing,
  type QuoteProcessPricing,
} from "./rules.schema"

export {
  QUOTE_PRICING_BOOK_ENV,
  clearQuotePricingBookCache,
  deriveMachineRateMinorPerSecond,
  deriveMaterialRateMinorPerCm3,
  findMaterialPricing,
  findProcessPricing,
  findRulesByVersion,
  loadQuotePricingBook,
  resolveActiveRules,
  type QuotePricingBookCode,
  type QuotePricingBookLoad,
} from "./rules"

export {
  QUOTE_PRICE_REFUSAL_CODES,
  applyQuoteMoneyFormula,
  calculateQuotePrice,
  calculateQuotePriceFromVolume,
  quotePriceDrift,
  verifyQuoteSnapshot,
  type QuoteMoneyComponents,
  type QuoteMoneyResult,
  type QuotePriceRefusalCode,
  type QuotePriceResult,
  type QuotePricingInput,
  type QuoteVolumePricingInput,
} from "./calculate-price"
