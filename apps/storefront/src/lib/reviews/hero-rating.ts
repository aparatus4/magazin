import type { RatingSummary } from "@forma/contracts/review";

/**
 * The hero's proof row, decided from data (§9.2, §9.10 VF-5, D-85).
 *
 * The concept's hero carries a five-star row reading "4.9 from 2,480 reviews".
 * That number is a demo claim and may never be ported, so the row is a *switch*
 * rather than copy: it states the studio's rating only when the Store API has
 * published reviews behind it, and otherwise says what it says today (delivery
 * and VAT, which `Home.Hero.metaNote` holds).
 *
 * Two rules, both of which the empty path depends on:
 *
 * 1. **A zero count answers `null`, whatever the average says.** A row that
 *    reads "5,0 din 0 recenzii" is the invented-review failure wearing a real
 *    number, and `{ average: null, count: 0 }` is exactly what an empty
 *    `/store/custom/reviews/summary` returns.
 * 2. **The average is formatted here, once, for the locale.** The contract
 *    already rounds to one decimal, so the only remaining decision is the
 *    decimal separator: Romanian reads "4,9", English "4.9". Passing a string
 *    to the client means the ICU message never has to guess at a format.
 *    The English locale is plain `en`, not the `en-RO` that `lib/currency` uses:
 *    a RON amount is Romanian money under either language, while a rating is a
 *    plain number and the English page reads "4.9 from 2,480 reviews".
 *
 * The filled-star count lives here too, because the concept's five filled stars
 * are only honest at 4.9 (which rounds to five). A 3,4 average beside five
 * filled stars is a claim the text then contradicts, so the row fills to the
 * rounded average instead — a deliberate divergence from the ported markup,
 * recorded in `docs/visual-fidelity.md`.
 */

export type HeroRating = {
  /** The average, already formatted for the locale ("4,9" / "4.9"). */
  average: string;
  /** How many published reviews the average is computed over. */
  count: number;
  /** Stars to fill, 0–5, from the rounded average. */
  filled: number;
};

const STAR_COUNT = 5;

export function heroRating(
  summary: RatingSummary,
  locale: string,
): HeroRating | null {
  if (!Number.isFinite(summary.count) || summary.count <= 0) return null;

  const { average } = summary;
  if (average === null || !Number.isFinite(average) || average <= 0) return null;

  return {
    average: new Intl.NumberFormat(locale === "ro" ? "ro-RO" : "en", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }).format(average),
    count: summary.count,
    filled: filledStars(average),
  };
}

/** Stars to fill for an average, clamped to the row the markup renders. */
export function filledStars(average: number): number {
  if (!Number.isFinite(average)) return 0;
  return Math.min(STAR_COUNT, Math.max(0, Math.round(average)));
}

export { STAR_COUNT };
