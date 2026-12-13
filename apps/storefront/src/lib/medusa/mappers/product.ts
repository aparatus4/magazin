import type { HttpTypes } from "@medusajs/types";
import { fromMedusaAmount } from "@forma/contracts/money";
import { ProductMetaV1Schema, type ProductMetaV1 } from "@forma/contracts/product";

export interface CatalogVariant {
  id: string;
  title: string | null;
  sku: string | null;
  priceMinor: number | null;
}

export interface CatalogProduct {
  id: string;
  handle: string;
  title: string;
  subtitle: string | null;
  description: string | null;
  thumbnail: string | null;
  imageAlt: string | null;
  categoryHandle: string | null;
  categoryName: string | null;
  availability: ProductMetaV1["availability"];
  /** Legacy single-language label; `leadTimeLabels` is preferred. */
  leadTimeLabel: string | null;
  leadTimeLabels: { ro: string; en: string } | null;
  materials: string[];
  finishes: string[];
  dimensions: ProductMetaV1["dimensions"];
  weightGrams: number;
  care: string | null;
  edition: string | null;
  designerNote: string | null;
  priceMinor: number | null;
  priceVaries: boolean;
  isProvisional: boolean;
  meta: ProductMetaV1;
  variants: CatalogVariant[];
}

function readMetadata(product: HttpTypes.StoreProduct) {
  return (product.metadata ?? {}) as Record<string, unknown>;
}

function imageAlt(product: HttpTypes.StoreProduct): string | null {
  const alt = product.images?.[0]?.metadata?.alt;
  return typeof alt === "string" && alt.trim() ? alt : null;
}

export function mapStoreProduct(
  product: HttpTypes.StoreProduct,
): CatalogProduct | null {
  const metadata = readMetadata(product);
  const parsed = ProductMetaV1Schema.safeParse(metadata.forma);

  if (!parsed.success) {
    console.warn(
      `[catalog] Skipping product ${product.handle ?? product.id}: invalid metadata.forma.`,
    );
    return null;
  }

  const meta = parsed.data;
  const variants: CatalogVariant[] = (product.variants ?? []).map((variant) => ({
    id: variant.id,
    title: variant.title ?? null,
    sku: variant.sku ?? null,
    // Medusa answers a major-unit amount (111.00); every component downstream
    // formats bani (`formatRon`). One boundary, here.
    priceMinor:
      typeof variant.calculated_price?.calculated_amount === "number"
        ? fromMedusaAmount(variant.calculated_price.calculated_amount)
        : null,
  }));

  const prices = variants
    .map((variant) => variant.priceMinor)
    .filter((price): price is number => typeof price === "number");

  const category = product.categories?.[0] ?? null;

  return {
    id: product.id,
    handle: product.handle,
    title: product.title,
    subtitle: product.subtitle ?? null,
    description: product.description ?? null,
    thumbnail: product.thumbnail ?? null,
    imageAlt: imageAlt(product),
    categoryHandle: category?.handle ?? null,
    categoryName: category?.name ?? null,
    availability: meta.availability,
    leadTimeLabel: meta.lead_time_label ?? null,
    leadTimeLabels: meta.lead_time_labels ?? null,
    materials: meta.materials,
    finishes: meta.finishes,
    dimensions: meta.dimensions,
    weightGrams: meta.weight_grams,
    care: meta.care ?? null,
    edition: meta.edition ?? null,
    designerNote: meta.designer_note ?? null,
    priceMinor: prices.length ? Math.min(...prices) : null,
    priceVaries: new Set(prices).size > 1,
    isProvisional: metadata.data_status === "provisional",
    meta,
    variants,
  };
}

export function mapStoreProducts(
  products: HttpTypes.StoreProduct[],
): CatalogProduct[] {
  return products
    .map(mapStoreProduct)
    .filter((product): product is CatalogProduct => product !== null);
}

/**
 * Availability is read through the validated schema, never from the raw
 * metadata: an invalid record must not silently match a filter.
 */
export function readProductAvailability(
  product: HttpTypes.StoreProduct,
): ProductMetaV1["availability"] | null {
  const parsed = ProductMetaV1Schema.safeParse(readMetadata(product).forma);
  return parsed.success ? parsed.data.availability : null;
}

/**
 * Lowest calculated variant price in minor units, used to sort the catalogue by
 * price. The Medusa Store API rejects `order` on calculated price, so the shop
 * sorts in memory over a bounded read.
 */
export function readLowestPriceMinor(
  product: HttpTypes.StoreProduct,
): number | null {
  const prices = (product.variants ?? [])
    .map((variant) => variant.calculated_price?.calculated_amount)
    .filter((price): price is number => typeof price === "number")
    .map((amount) => fromMedusaAmount(amount));

  return prices.length ? Math.min(...prices) : null;
}

/**
 * Lead-time copy is authored per locale in product metadata so Romanian pages
 * never fall back to English. Older records may only carry the legacy English
 * label; Romanian is the primary market, so it is the safe default.
 */
export function resolveLeadTimeLabel(
  product: CatalogProduct,
  locale: string,
): string | null {
  if (product.leadTimeLabels) {
    return locale === "en"
      ? product.leadTimeLabels.en
      : product.leadTimeLabels.ro;
  }

  return product.leadTimeLabel;
}

/**
 * Product imagery is stored as an absolute URL by the seed, built from
 * `PUBLIC_ASSET_BASE_URL` (default `http://localhost:3000`). Two shapes must
 * become same-origin paths before they reach `next/image`:
 *
 * 1. a URL on this site's own origin (`NEXT_PUBLIC_SITE_URL`) — the normal case;
 * 2. a loopback `/renders/…` URL — the seed's dev default. A deployed browser
 *    cannot load `http://localhost:3000`, so the Next optimizer answers 400 and
 *    every card is blank (found on staging, 2026-12-11). Serving the path from
 *    the storefront's own `public/` is the only sane reading of that data.
 *
 * A loopback URL outside `/renders/` is left alone on purpose: it is a bug worth
 * seeing, not one to rewrite silently.
 */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function resolveImageSrc(url: string | null): string | null {
  if (!url) return null;

  try {
    const parsed = new URL(url);
    const site = process.env.NEXT_PUBLIC_SITE_URL;

    if (site) {
      const siteUrl = new URL(site);
      if (parsed.origin === siteUrl.origin) {
        return `${parsed.pathname}${parsed.search}`;
      }
    }

    if (LOOPBACK_HOSTS.has(parsed.hostname) && parsed.pathname.startsWith("/renders/")) {
      return `${parsed.pathname}${parsed.search}`;
    }

    return url;
  } catch {
    return url;
  }
}
