import "server-only";
import { getCurrencyDisplay } from "@/lib/env";
import { formatIndicativeEurAmount } from "@/lib/currency/indicative";

export function formatRon(minor: number | null, locale: string): string | null {
  if (minor === null) return null;

  return new Intl.NumberFormat(locale === "ro" ? "ro-RO" : "en-RO", {
    style: "currency",
    currency: "RON",
    minimumFractionDigits: minor % 100 === 0 ? 0 : 2,
    maximumFractionDigits: minor % 100 === 0 ? 0 : 2,
  }).format(minor / 100);
}

export function formatIndicativeEur(
  minor: number | null,
  locale: string,
): string | null {
  // The rate is validated once at the env boundary: a placeholder, a malformed
  // number, or a rejected rate date yields null here instead of a bad price.
  // The arithmetic and the formatting live in `./indicative.ts`, which has no
  // `server-only` marker so `test/currency-display.test.mjs` can drive it.
  const { rate } = getCurrencyDisplay();

  return formatIndicativeEurAmount(minor, rate, locale);
}

export function formatWeight(grams: number, locale: string): string {
  return new Intl.NumberFormat(locale === "ro" ? "ro-RO" : "en-RO", {
    maximumFractionDigits: 0,
  }).format(grams);
}

export function formatDimensions(
  dimensions: { width: number; height: number; depth: number; unit: string },
  locale: string,
): string {
  const number = new Intl.NumberFormat(locale === "ro" ? "ro-RO" : "en-RO", {
    maximumFractionDigits: 1,
  });

  return `${number.format(dimensions.width)} × ${number.format(
    dimensions.height,
  )} × ${number.format(dimensions.depth)} ${dimensions.unit}`;
}
