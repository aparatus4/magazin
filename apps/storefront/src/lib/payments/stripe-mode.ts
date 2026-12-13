/**
 * Whether this deployment can take real money (§9.6, the launch gate).
 *
 * Stripe publishable keys carry their own mode in the prefix, so the browser can
 * tell test from live without asking the server. That matters because the two
 * deployment mistakes look identical in an env gate that only checks `pk_`:
 * shipping with a test key (a real card is declined at the last step, in front of
 * a customer) and shipping with a live key while everyone believes it is a test
 * (a real card is charged while the team thinks it is exercising a sandbox).
 *
 * The rule is deliberately narrow: cards are closed **only** when a production
 * deployment holds anything other than a live key. Local development is left
 * alone, because test keys are how the checkout is exercised.
 */
export type StripeMode = "test" | "live" | "unset"

export function stripeModeOf(key: string | null | undefined): StripeMode {
  if (!key) return "unset"
  if (key.startsWith("pk_test_")) return "test"
  if (key.startsWith("pk_live_")) return "live"
  return "unset"
}

/** True when the shop must not mount a payment element for the public. */
export function paymentsClosedToPublic(
  mode: StripeMode,
  isProduction: boolean
): boolean {
  return isProduction && mode !== "live"
}
