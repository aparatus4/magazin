import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  absolutePageUrl,
  buildPageMetadata,
  openGraphLocale,
  pagePath,
  SITE_NAME,
} from "../src/lib/seo/metadata.ts";

/**
 * `og:url` and the canonical are one fact written twice, and the 2026-12-11 QA
 * crawl found the second copy missing on all 70 sitemap URLs (F-05). These
 * cases pin the pair at the helper, and the last one pins that no page can
 * reintroduce a hand-written canonical beside it.
 */

const siteUrl = "https://forma.example";

const home = buildPageMetadata({ siteUrl, locale: "ro", path: "/", card: "own" });
const product = buildPageMetadata({
  siteUrl,
  locale: "ro",
  path: "/products/halo-lamp",
  card: "own",
});

// --- the url itself ---------------------------------------------------------

test("og:url is absolute, locale-prefixed and equal to the canonical", () => {
  assert.equal(
    product.openGraph.url,
    "https://forma.example/ro/products/halo-lamp",
  );
  assert.equal(product.alternates.canonical, product.openGraph.url);
});

test("the same page in the other locale names the other locale", () => {
  const english = buildPageMetadata({
    siteUrl,
    locale: "en",
    path: "/products/halo-lamp",
  });

  assert.equal(english.openGraph.url, "https://forma.example/en/products/halo-lamp");
  assert.deepEqual(english.alternates.languages, {
    ro: "/ro/products/halo-lamp",
    en: "/en/products/halo-lamp",
  });
});

test("the locale home is /{locale}, never /{locale}/", () => {
  assert.equal(home.openGraph.url, "https://forma.example/ro");
  assert.equal(home.alternates.canonical, "https://forma.example/ro");
});

test("paths are normalised rather than trusted", () => {
  assert.equal(pagePath("ro", ""), "/ro");
  assert.equal(pagePath("ro", "/"), "/ro");
  assert.equal(pagePath("ro", "shop"), "/ro/shop");
  assert.equal(pagePath("ro", "/shop/"), "/ro/shop");
  assert.equal(
    absolutePageUrl("https://forma.example/", "en", "shop/"),
    "https://forma.example/en/shop",
  );
});

test("a trailing slash on the origin is not doubled", () => {
  const withSlash = buildPageMetadata({
    siteUrl: "https://forma.example/",
    locale: "ro",
    path: "/shop",
  });

  assert.equal(withSlash.openGraph.url, "https://forma.example/ro/shop");
});

// --- the shared card block (D-64) ------------------------------------------

test("the shared card fields are declared and nothing else is", () => {
  assert.equal(product.openGraph.type, "website");
  assert.equal(product.openGraph.siteName, SITE_NAME);
  assert.equal(product.openGraph.locale, "ro_RO");

  // D-64: a page-level openGraph replaces the layout's whole, so this block
  // must not carry a title or description — Next derives those from the page's
  // own metadata. A segment that owns a card file also leaves `images` out
  // (`card: "own"`), because the file convention supplies the hashed URL.
  assert.deepEqual(Object.keys(product.openGraph).sort(), [
    "locale",
    "siteName",
    "type",
    "url",
  ]);
});

test("a route without a card of its own names the locale's site card", () => {
  const shop = buildPageMetadata({ siteUrl, locale: "en", path: "/shop" });

  // The 2026-12-12 crawl: leaving `images` out made 40 of 70 sitemap URLs share
  // no image at all, because an ancestor's `opengraph-image` file does not reach
  // a descendant that sets its own `openGraph`.
  assert.deepEqual(shop.openGraph.images, [
    {
      url: "https://forma.example/en/opengraph-image",
      alt: SITE_NAME,
    },
  ]);
  assert.deepEqual(Object.keys(shop.openGraph).sort(), [
    "images",
    "locale",
    "siteName",
    "type",
    "url",
  ]);
});

test("a segment that owns its card opts out of the site card", () => {
  assert.equal("images" in product.openGraph, false);
  assert.equal("images" in home.openGraph, false);
});

test("og:locale is a territory tag in both locales", () => {
  assert.equal(openGraphLocale("ro"), "ro_RO");
  assert.equal(openGraphLocale("en"), "en_GB");
});

// --- hreflang ---------------------------------------------------------------

test("the ro/en pair is derived by default", () => {
  assert.deepEqual(home.alternates.languages, { ro: "/ro", en: "/en" });
});

test("a caller can add x-default, as the locale layout does", () => {
  const layout = buildPageMetadata({
    siteUrl,
    locale: "ro",
    path: "/",
    languages: { ro: "/ro", en: "/en", "x-default": "/ro" },
  });

  assert.deepEqual(layout.alternates.languages, {
    ro: "/ro",
    en: "/en",
    "x-default": "/ro",
  });
  assert.equal(layout.openGraph.url, "https://forma.example/ro");
});

test("a noindex route can omit hreflang and keep its url", () => {
  const search = buildPageMetadata({
    siteUrl,
    locale: "ro",
    path: "/search",
    languages: null,
  });

  assert.equal("languages" in search.alternates, false);
  assert.equal(search.alternates.canonical, "https://forma.example/ro/search");
  assert.equal(search.openGraph.url, "https://forma.example/ro/search");
});

// --- the shape gate ---------------------------------------------------------
//
// The helper only prevents the defect if it is the *only* writer. A page that
// hand-writes `alternates.canonical` (or its own `openGraph`) silently leaves
// og:url behind, which is exactly how F-05 happened, and no type check or unit
// test of the helper would see it. So the tree is read here: every
// `generateMetadata` site must go through `pageMetadata`, and no route under
// `app/` may name either URL field itself.

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, "..", "src", "app");

function routeFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...routeFiles(full));
    } else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

const routes = routeFiles(appDir).map((file) => ({
  file: relative(appDir, file),
  source: readFileSync(file, "utf8"),
}));

test("no route hand-writes a canonical or an openGraph block", () => {
  const offenders = routes
    .filter(({ source }) => /canonical\s*:/.test(source) || /\bopenGraph\s*:/.test(source))
    .map(({ file }) => file);

  assert.deepEqual(offenders, [], "these routes must use pageMetadata() instead");
});

test("every generateMetadata site derives its urls through the helper", () => {
  const sites = routes.filter(({ source }) => source.includes("generateMetadata"));
  assert.ok(sites.length >= 25, `expected the whole storefront, found ${sites.length}`);

  const missing = sites
    .filter(
      ({ source }) =>
        !source.includes('from "@/lib/seo/page-metadata"') ||
        !source.includes("pageMetadata({"),
    )
    .map(({ file }) => file);

  assert.deepEqual(missing, []);
});

// --- the card gate ----------------------------------------------------------
//
// `card: "own"` is only honest where a card file actually exists in that
// segment (or an ancestor below `app/[locale]`); used anywhere else it would
// switch the share card off, which is the defect the previous test section
// exists to prevent. And a segment that ships a card file must use it, or the
// route shares the brand card while paying for a renderer nobody reads.

function filesIn(dir) {
  return readdirSync(dir);
}

function cardFileIn(dir) {
  return filesIn(dir).some((entry) => /^opengraph-image\.(tsx|ts|jsx|js)$/.test(entry));
}

function cardFileInTree(relativeFile) {
  // The page's **own** segment, not an ancestor: an `opengraph-image` in a
  // parent segment is exactly what does not reach a descendant that sets its
  // own `openGraph` (the 40-page measurement above).
  return cardFileIn(dirname(join(appDir, relativeFile)));
}

test("card: own is used only where a card file exists", () => {
  const offenders = routes
    .filter(({ source }) => /card:\s*"own"/.test(source))
    .filter(({ file }) => !cardFileInTree(file))
    .map(({ file }) => file);

  assert.deepEqual(offenders, [], "these routes would share no image at all");
});

test("a segment that owns a card file uses it", () => {
  const offenders = routes
    .filter(({ file }) => /(^|\/)page\.tsx$/.test(file))
    .filter(({ file }) => cardFileIn(dirname(join(appDir, file))))
    .filter(({ source }) => !/card:\s*"own"/.test(source))
    .map(({ file }) => file);

  assert.deepEqual(offenders, [], "a route with its own card must pass card: \"own\"");
});
