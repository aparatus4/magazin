/**
 * The indicative EUR conversion: arithmetic and formatting, nothing else.
 *
 * It lives beside `display.ts` rather than inside it because that module is
 * `server-only`, and a module that throws on import from a Client Component
 * also throws under `node --test` — so the number a customer reads would have
 * no verifier. Everything here is pure: the rate arrives as an argument from
 * the env boundary, never from `process.env`, so the test drives the same
 * function the pages drive.
 *
 * RON minor units stay the source of truth. This figure is display-only and
 * never reaches Medusa, checkout, analytics purchase values or JSON-LD.
 */

/** Whole euro cents — the precision the UI shows, and Intl's EUR default. */
export const EUR_DECIMAL_PLACES = 2;

/**
 * RON minor units ÷ rate, rounded to whole cents, or `null` when there is no
 * figure to show.
 *
 * `null` rather than `0`, `NaN` or a stale number is the contract: every caller
 * renders on a truthy value, so an unset, malformed or rejected rate shows no
 * conversion at all instead of a wrong price.
 */
export function indicativeEurAmount(
  minor: number | null,
  rate: number | null,
): number | null {
  if (minor === null || !Number.isFinite(minor)) return null;
  if (rate === null || !Number.isFinite(rate) || rate <= 0) return null;

  const factor = 10 ** EUR_DECIMAL_PLACES;
  // One expression, one rounding: half-up on the cent, so 0.625 becomes 0.63
  // and the figure never drifts by a cent between two callers.
  return Math.round((minor / 100 / rate) * factor) / factor;
}

/**
 * The same figure, formatted for the locale — or `null` when there is none.
 *
 * The locale picks the number format only; the currency is always EUR and the
 * amount is always this conversion, so no caller can render a bare number and
 * forget that it is indicative.
 */
export function formatIndicativeEurAmount(
  minor: number | null,
  rate: number | null,
  locale: string,
): string | null {
  const amount = indicativeEurAmount(minor, rate);
  if (amount === null) return null;

  return new Intl.NumberFormat(locale === "ro" ? "ro-RO" : "en-RO", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: EUR_DECIMAL_PLACES,
    maximumFractionDigits: EUR_DECIMAL_PLACES,
  }).format(amount);
}
