/**
 * schema.org builders for the storefront's JSON-LD.
 *
 * Pure module on purpose: no `server-only`, no `process.env`, no `next/*`
 * imports, so `node --test` can cover the emission rules — in particular the
 * rule that a provisional price never reaches an `Offer` (PLAN.md decision 13
 * keeps the seeded RON values as placeholders until a documented conversion).
 */

export type JsonLdNode = Record<string, unknown>;

const BRAND_NAME = "3D Print Studio";
const BRAND_DESCRIPTION =
  "3D Print Studio is a Brooklyn 3D-printing atelier making personalised objects, printed to order.";

/** RON minor units → schema.org price string ("755.00"). */
export function ronPrice(minor: number): string {
  return (minor / 100).toFixed(2);
}

/**
 * schema.org availability for a 3D Print Studio availability label.
 *
 * Only `ready` is a stock claim we can make: the catalogue marks a product
 * ready when it ships from stock, so `InStock` is honest. Made-to-order and
 * custom work deliberately emit nothing — `InStock` would be false and
 * `BackOrder` would claim a restock that does not exist.
 */
export function schemaAvailability(availability: string): string | null {
  return availability === "ready" ? "https://schema.org/InStock" : null;
}

/** Turn a site-relative path into an absolute URL; leave absolute URLs alone. */
export function absoluteUrl(siteUrl: string, value: string): string {
  if (/^https?:\/\//i.test(value)) return value;
  const base = siteUrl.replace(/\/+$/, "");
  return `${base}${value.startsWith("/") ? value : `/${value}`}`;
}

/** JSON safe to inline in a `<script>`: `<` is escaped so `</script>` cannot break out. */
export function serializeJsonLd(data: JsonLdNode): string {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

export function organizationJsonLd({
  siteUrl,
  locale,
}: {
  siteUrl: string;
  locale: string;
}): JsonLdNode {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${siteUrl.replace(/\/+$/, "")}/#organization`,
    name: BRAND_NAME,
    url: `${siteUrl.replace(/\/+$/, "")}/${locale}`,
    description: BRAND_DESCRIPTION,
    slogan: "Objects, made personal.",
    knowsLanguage: ["ro-RO", "en-GB"],
  };
}

export function websiteJsonLd({
  siteUrl,
  locale,
}: {
  siteUrl: string;
  locale: string;
}): JsonLdNode {
  const base = siteUrl.replace(/\/+$/, "");
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${base}/#website`,
    url: `${base}/${locale}`,
    name: BRAND_NAME,
    inLanguage: locale === "ro" ? "ro-RO" : "en-GB",
    publisher: { "@id": `${base}/#organization` },
    // The search route exists (`/{locale}/search`), so a site-search action is
    // a real capability rather than a claim (PLAN.md §9.5).
    potentialAction: {
      "@type": "SearchAction",
      target: {
        "@type": "EntryPoint",
        urlTemplate: `${base}/${locale}/search?q={search_term_string}`,
      },
      "query-input": "required name=search_term_string",
    },
  };
}

export interface ProductJsonLdInput {
  siteUrl: string;
  locale: string;
  handle: string;
  title: string;
  description?: string | null;
  sku?: string | null;
  images: string[];
  /** Lowest priced variant in RON minor units, or null when nothing is priced. */
  priceMinor: number | null;
  /** Highest priced variant, used for the `AggregateOffer` upper bound. */
  priceHighMinor?: number | null;
  /** Number of variants that carry a RON price. */
  pricedVariantCount?: number;
  availability: string;
  /** Seeded placeholder price: rendered for shoppers, never asserted as an offer. */
  isProvisional?: boolean;
  /**
   * Published rating, when the product has one.
   *
   * Absent or `count: 0` emits nothing: §9.8 item 6 and the SEO rules both say a
   * `Review`/`AggregateRating` node exists only for real, verified reviews, and
   * markup is exactly where an invented rating would outlive any page-copy fix.
   */
  rating?: { average: number; count: number } | null;
}

export function productJsonLd(input: ProductJsonLdInput): JsonLdNode {
  const url = absoluteUrl(input.siteUrl, `/${input.locale}/products/${input.handle}`);
  const availability = schemaAvailability(input.availability);

  const node: JsonLdNode = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: input.title,
    url,
    brand: { "@type": "Brand", name: BRAND_NAME },
    ...(input.description ? { description: input.description } : {}),
    ...(input.sku ? { sku: input.sku } : {}),
    ...(input.images.length
      ? { image: input.images.map((image) => absoluteUrl(input.siteUrl, image)) }
      : {}),
  };

  // The rating is independent of the price: reviews can be real while the seeded
  // RON price is still provisional, so this is emitted before the offer gate.
  if (input.rating && input.rating.count > 0 && Number.isFinite(input.rating.average)) {
    node.aggregateRating = {
      "@type": "AggregateRating",
      ratingValue: input.rating.average.toFixed(1),
      reviewCount: input.rating.count,
      bestRating: "5",
      worstRating: "1",
    };
  }

  const low = input.priceMinor;
  const priced = typeof low === "number" && low > 0;
  if (!priced || input.isProvisional) return node;

  const high =
    typeof input.priceHighMinor === "number" && input.priceHighMinor >= low!
      ? input.priceHighMinor
      : low!;

  const offer: JsonLdNode = {
    "@type": "Offer",
    priceCurrency: "RON",
    price: ronPrice(low!),
    url,
    ...(availability ? { availability } : {}),
  };

  node.offers =
    high > low!
      ? {
          "@type": "AggregateOffer",
          priceCurrency: "RON",
          lowPrice: ronPrice(low!),
          highPrice: ronPrice(high),
          offerCount: Math.max(1, input.pricedVariantCount ?? 1),
          url,
          ...(availability ? { availability } : {}),
        }
      : offer;

  return node;
}

export interface Crumb {
  name: string;
  /** Site-relative path, e.g. `/ro/shop/home`. */
  path: string;
}

export function breadcrumbJsonLd({
  siteUrl,
  items,
}: {
  siteUrl: string;
  items: Crumb[];
}): JsonLdNode {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: absoluteUrl(siteUrl, item.path),
    })),
  };
}
