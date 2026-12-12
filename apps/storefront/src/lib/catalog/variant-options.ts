/**
 * The product page's variant selector, as data.
 *
 * Pure so the rule is testable without a browser: every variant Medusa returns
 * is offered, and one without a RON price in this region is marked unavailable
 * instead of disappearing. Dropping it silently (§9.5 item 2148) made a
 * two-finish product look like a one-finish product, which is the catalogue
 * lying about what it carries.
 */

export interface VariantSource {
  id: string;
  title: string | null;
  sku: string | null;
  /** `null` when Medusa has no calculated price for this region. */
  priceMinor: number | null;
}

export interface VariantOption {
  id: string;
  available: boolean;
  label: string;
}

export interface VariantOptionCopy {
  /** The page's own currency formatter (minor units in, display string out). */
  formatPrice: (minor: number) => string | null;
  /** "Not available online" in the page's language. */
  unavailableLabel: string;
}

export function buildVariantOptions(
  variants: readonly VariantSource[],
  copy: VariantOptionCopy,
): VariantOption[] {
  return variants.map((variant) => {
    const priced = typeof variant.priceMinor === "number" && variant.priceMinor > 0;
    const name = variant.title ?? variant.sku ?? "—";

    return {
      id: variant.id,
      available: priced,
      label: priced
        ? `${name} — ${copy.formatPrice(variant.priceMinor as number) ?? ""}`
        : `${name} — ${copy.unavailableLabel}`,
    };
  });
}

/** The option a `<select>` should land on: the first one that can be bought. */
export function firstAvailableVariant(
  options: readonly VariantOption[],
): VariantOption | null {
  return options.find((option) => option.available) ?? options[0] ?? null;
}

export function hasPurchasableVariant(options: readonly VariantOption[]): boolean {
  return options.some((option) => option.available);
}
