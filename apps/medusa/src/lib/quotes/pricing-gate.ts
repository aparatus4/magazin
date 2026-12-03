/**
 * Is the studio's price book approved yet? (§9.7 item 2573)
 *
 * The pricing engine has no rates until Section 3 approves them, so the whole
 * pipeline deliberately stops at `review_required`. This gate is the single
 * place that answers "may we compute a price?"; the estimate workflow reads it
 * and the conversion workflow refuses a cart it cannot price.
 */
export function quotePricingApproved(
  source: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(source.QUOTE_PRICING_RULES_JSON?.trim())
}

export const PRICING_RULES_NOT_APPROVED = "PRICING_RULES_NOT_APPROVED"
