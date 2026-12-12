import type { Metadata } from "next";

/**
 * The URL a page advertises to crawlers and to share cards, in one place.
 *
 * `alternates.canonical` and `openGraph.url` are two views of the same fact, so
 * one function produces both rather than each of the storefront's
 * `generateMetadata` sites writing them by hand: the 2026-12-11 QA crawl found
 * `og:url` missing on **all 70** sitemap URLs (F-05) because the canonical was
 * hand-written at 27 sites and the second copy of the same path was never
 * added. Adding it by hand a 28th time would have reproduced the defect.
 *
 * What this module deliberately does *not* emit is `openGraph.title` or
 * `openGraph.description`. A page-level `openGraph` object replaces the
 * layout's whole — Next merges metadata **shallowly** — and Next already fills
 * those two from the page's own `title`/`description`. That is the arrangement
 * D-64 settled on after a layout-level title was stamped onto every product
 * link.
 *
 * Images are the one field Next does **not** fill for a descendant. The
 * `opengraph-image` file convention attaches the card of the page's *own*
 * segment; it does not reach down from an ancestor once a page sets its own
 * `openGraph`. The first version of this helper left `images` out on the
 * assumption that it did, and the 2026-12-12 crawl measured the result: 40 of
 * 70 sitemap URLs (every route without a card file — shop, category,
 * collections, materials, reviews, about, the two index pages) served no
 * `og:image` at all, where the layout's site-wide card had been inherited
 * before. So the shared block now names the locale's brand card by default,
 * and the three segments that own a card of their own (the locale layout,
 * a product, a case study) pass `card: "own"` to leave the file convention in
 * charge of the hashed, per-page URL.
 *
 * Pure on purpose, the same shape as `robots.ts`: the site origin is an input,
 * so `node --test` pins the output without a Next server or a parsed
 * environment. `page-metadata.ts` is the server-side caller that supplies the
 * origin from `getSiteUrl()`.
 */

/** The site's name as share cards, JSON-LD and the title template say it. */
export const SITE_NAME = "3D Print Studio";

/**
 * `og:locale` is a territory-bearing tag, not the URL locale segment: `ro_RO`
 * and `en_GB`, never plain `ro`/`en`.
 */
export function openGraphLocale(locale: string): string {
  return locale === "ro" ? "ro_RO" : "en_GB";
}

/**
 * A locale-relative path with exactly one leading slash and no trailing one.
 *
 * `/` and `""` both mean the locale home, so they normalise to the empty
 * suffix: `/ro`, not `/ro/` — the canonical the pages emitted by hand.
 */
function normalisePath(path: string): string {
  const trimmed = path.trim();

  if (trimmed === "" || trimmed === "/") {
    return "";
  }

  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;

  return withLeading.endsWith("/") ? withLeading.slice(0, -1) : withLeading;
}

/** The in-site, locale-prefixed path (`/ro/products/halo-lamp`). */
export function pagePath(locale: string, path: string): string {
  return `/${locale}${normalisePath(path)}`;
}

/**
 * The absolute URL for a page, built from the one origin the deployment
 * declares. A trailing slash on the origin is tolerated rather than doubled.
 */
export function absolutePageUrl(
  siteUrl: string,
  locale: string,
  path: string,
): string {
  return `${siteUrl.replace(/\/+$/, "")}${pagePath(locale, path)}`;
}

export interface PageMetadataInput {
  /** The origin the deployment serves, with no trailing slash requirement. */
  siteUrl: string;
  /** The URL locale segment (`ro` | `en`). */
  locale: string;
  /** The page's path *below* the locale segment; `""` for the locale home. */
  path: string;
  /**
   * The `hreflang` map. Omitted means the ro/en pair for this path; `null`
   * omits it, which is what a `noindex` route such as `/search` does.
   */
  languages?: Record<string, string> | null;
  /**
   * Which card the page advertises. `site` (the default) names the locale's
   * generated brand card, so a route without a card file still shares a real
   * image. `own` omits `images` entirely and leaves the page's own
   * `opengraph-image` segment in charge — which is what product, case-study and
   * the locale layout do.
   */
  card?: "site" | "own";
}

export interface PageMetadata {
  alternates: NonNullable<Metadata["alternates"]>;
  openGraph: NonNullable<Metadata["openGraph"]>;
}

/**
 * The two URL-bearing metadata blocks for one page. Spread the result into a
 * `generateMetadata` return value; everything else stays that page's own.
 */
export function buildPageMetadata(input: PageMetadataInput): PageMetadata {
  const canonical = absolutePageUrl(input.siteUrl, input.locale, input.path);

  const languages =
    input.languages === undefined
      ? {
          ro: pagePath("ro", input.path),
          en: pagePath("en", input.path),
        }
      : input.languages;

  // The card file in the locale segment (`app/[locale]/opengraph-image.tsx`)
  // answers on this unhashed path as well as on the hash Next appends, so it is
  // a stable URL to name rather than a build-specific one.
  const siteCard = absolutePageUrl(input.siteUrl, input.locale, "/opengraph-image");

  return {
    alternates:
      languages === null ? { canonical } : { canonical, languages },
    openGraph: {
      type: "website",
      siteName: SITE_NAME,
      locale: openGraphLocale(input.locale),
      url: canonical,
      ...(input.card === "own"
        ? {}
        : {
            // URL and alt only. The card's dimensions travel with the image
            // response (`OG_IMAGE_SIZE` in `og-text.ts`, which renders it);
            // this module stays import-free so `node --test` can load it, and
            // repeating 1200×630 here would be a second copy of one fact.
            images: [{ url: siteCard, alt: SITE_NAME }],
          }),
    },
  };
}
