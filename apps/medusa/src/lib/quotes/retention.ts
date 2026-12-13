/**
 * Quote-asset retention (§9.7 item 2578, §8.7.3 K).
 *
 * The durations are the plan's K table, not a new policy: a rejected model is
 * kept 7 days, an accepted model 24 months after the quote converts. The table
 * itself is still "proposed defaults pending legal review" (D-2), so the sweep
 * is built but **switched off** unless the deployment sets
 * `QUOTE_RETENTION_APPROVED=true`. That is the honest shape: the machinery and
 * its tests exist, and no customer file disappears because an agent guessed a
 * retention period the owner never approved.
 *
 * Accepted quotes and orders are never deleted by this sweep — only the model
 * bytes and their asset rows. The quote, its price snapshot, its analysis and
 * its events survive, which is what "preserve accepted quote/order records"
 * means.
 */

export const QUOTE_RETENTION_POLICY = {
  /** The plan version these numbers were taken from. */
  source: "PLAN.md §8.7.3 K",
  rejected_days: 7,
  accepted_model_months: 24,
} as const

export type QuoteRetentionEnv = {
  QUOTE_RETENTION_APPROVED?: string
}

/**
 * Legal review gate (D-2). Default off, and only the exact string `true` turns
 * it on: a typo must keep files, not delete them.
 */
export function isQuoteRetentionApproved(
  env: QuoteRetentionEnv = process.env as QuoteRetentionEnv,
): boolean {
  return env.QUOTE_RETENTION_APPROVED === "true"
}

export function quoteRetentionCutoffs(now: Date): {
  rejected_before: Date
  converted_before: Date
} {
  const rejectedBefore = new Date(now.getTime())
  rejectedBefore.setUTCDate(rejectedBefore.getUTCDate() - QUOTE_RETENTION_POLICY.rejected_days)

  const convertedBefore = new Date(now.getTime())
  convertedBefore.setUTCMonth(
    convertedBefore.getUTCMonth() - QUOTE_RETENTION_POLICY.accepted_model_months,
  )

  return { rejected_before: rejectedBefore, converted_before: convertedBefore }
}
