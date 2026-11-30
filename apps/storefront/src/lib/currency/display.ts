import "server-only";
import { getCurrencyDisplay } from "@/lib/env";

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
  if (minor === null) return null;

  // The rate is validated once at the env boundary: a placeholder, a malformed
  // number, or an expired rate date yields null here instead of a bad price.
  const { rate } = getCurrencyDisplay();
  if (rate === null) return null;

  const eur = Math.round((minor / 100 / rate) * 100) / 100;

  return new Intl.NumberFormat(locale === "ro" ? "ro-RO" : "en-RO", {
    style: "currency",
    currency: "EUR",
  }).format(eur);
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
