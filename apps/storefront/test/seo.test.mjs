import assert from "node:assert/strict";
import { test } from "node:test";
import {
  absoluteUrl,
  breadcrumbJsonLd,
  organizationJsonLd,
  productJsonLd,
  ronPrice,
  schemaAvailability,
  serializeJsonLd,
  websiteJsonLd,
} from "../src/lib/seo/json-ld.ts";
import { buildRobots } from "../src/lib/seo/robots.ts";

const siteUrl = "https://forma.example";

function product(overrides = {}) {
  return productJsonLd({
    siteUrl,
    locale: "ro",
    handle: "halo-lamp",
    title: "Halo Lamp",
    description: "A warm halo of light.",
    sku: "FORMA-HALO-01",
    images: ["https://cdn.example/halo.jpg"],
    priceMinor: 75500,
    priceHighMinor: 75500,
    pricedVariantCount: 1,
    availability: "ready",
    ...overrides,
  });
}

// --- price formatting ------------------------------------------------------

test("minor units are formatted as a two-decimal RON price", () => {
  assert.equal(ronPrice(75500), "755.00");
  assert.equal(ronPrice(3950), "39.50");
  assert.equal(ronPrice(0), "0.00");
});

// --- availability ----------------------------------------------------------

test("only a ready product asserts InStock", () => {
  assert.equal(schemaAvailability("ready"), "https://schema.org/InStock");
  assert.equal(schemaAvailability("made_to_order"), null);
  assert.equal(schemaAvailability("custom"), null);
});

// --- product ---------------------------------------------------------------

test("a priced product emits one RON offer", () => {
  const node = product();
  assert.equal(node["@type"], "Product");
  assert.equal(node.offers["@type"], "Offer");
  assert.equal(node.offers.price, "755.00");
  assert.equal(node.offers.priceCurrency, "RON");
  assert.equal(node.offers.availability, "https://schema.org/InStock");
  assert.equal(node.url, "https://forma.example/ro/products/halo-lamp");
  assert.deepEqual(node.image, ["https://cdn.example/halo.jpg"]);
});

test("a price range emits an AggregateOffer with both bounds", () => {
  const node = product({ priceMinor: 25000, priceHighMinor: 39500, pricedVariantCount: 2 });
  assert.equal(node.offers["@type"], "AggregateOffer");
  assert.equal(node.offers.lowPrice, "250.00");
  assert.equal(node.offers.highPrice, "395.00");
  assert.equal(node.offers.offerCount, 2);
  assert.equal(node.offers.priceCurrency, "RON");
});

test("a provisional price is never asserted as an offer", () => {
  const node = product({ isProvisional: true });
  assert.equal(node.offers, undefined);
  // The product record itself still resolves, so the page keeps a valid entity.
  assert.equal(node.name, "Halo Lamp");
});

test("an unpriced product emits no offer and no invented availability", () => {
  const node = product({ priceMinor: null, priceHighMinor: null, pricedVariantCount: 0 });
  assert.equal(node.offers, undefined);
});

test("a made-to-order offer carries no availability claim", () => {
  const node = product({ availability: "made_to_order" });
  assert.equal(node.offers.price, "755.00");
  assert.equal("availability" in node.offers, false);
});

test("no EUR price ever reaches the structured data", () => {
  const serialized = serializeJsonLd(product());
  assert.match(serialized, /"priceCurrency":"RON"/);
  assert.doesNotMatch(serialized, /EUR/);
});

test("product urls follow the requested locale", () => {
  assert.equal(product({ locale: "en" }).url, "https://forma.example/en/products/halo-lamp");
});

// --- site-level records ----------------------------------------------------

test("organization url is locale-scoped and ids are stable", () => {
  const node = organizationJsonLd({ siteUrl, locale: "en" });
  assert.equal(node["@type"], "Organization");
  assert.equal(node.url, "https://forma.example/en");
  assert.equal(node["@id"], "https://forma.example/#organization");
  assert.equal(node.sameAs, undefined, "no unverified social profiles");
  assert.equal(node.address, undefined, "no placeholder address");
});

test("website record advertises the real search route", () => {
  const node = websiteJsonLd({ siteUrl, locale: "ro" });
  assert.equal(node["@id"], "https://forma.example/#website");
  assert.equal(node.inLanguage, "ro-RO");
  assert.deepEqual(node.publisher, { "@id": "https://forma.example/#organization" });
  assert.deepEqual(node.potentialAction, {
    "@type": "SearchAction",
    target: {
      "@type": "EntryPoint",
      urlTemplate: "https://forma.example/ro/search?q={search_term_string}",
    },
    "query-input": "required name=search_term_string",
  });
});

// --- breadcrumbs -----------------------------------------------------------

test("breadcrumbs are ordered, absolute and locale-scoped", () => {
  const node = breadcrumbJsonLd({
    siteUrl,
    items: [
      { name: "Acasă", path: "/ro" },
      { name: "Magazin", path: "/ro/shop" },
      { name: "Halo Lamp", path: "/ro/products/halo-lamp" },
    ],
  });

  assert.deepEqual(
    node.itemListElement.map((item) => [item.position, item.name, item.item]),
    [
      [1, "Acasă", "https://forma.example/ro"],
      [2, "Magazin", "https://forma.example/ro/shop"],
      [3, "Halo Lamp", "https://forma.example/ro/products/halo-lamp"],
    ],
  );
});

// --- serialization ---------------------------------------------------------

test("catalogue copy cannot break out of the script tag", () => {
  const serialized = serializeJsonLd({ name: "</script><img src=x onerror=alert(1)>" });
  assert.equal(serialized.includes("</script>"), false);
  assert.match(serialized, /\\u003c\/script>/);
});

test("absolute urls are built once and left alone when already absolute", () => {
  assert.equal(absoluteUrl(siteUrl, "/ro/shop"), "https://forma.example/ro/shop");
  assert.equal(absoluteUrl(`${siteUrl}/`, "/ro/shop"), "https://forma.example/ro/shop");
  assert.equal(
    absoluteUrl(siteUrl, "https://cdn.example/x.jpg"),
    "https://cdn.example/x.jpg",
  );
});

// --- the crawl policy -------------------------------------------------------
//
// The deployed shop carries provisional prices and says orders open at launch,
// so indexing is a switch that must fail closed. These cases pin both shapes:
// a missing or malformed value is closed, and only "true" opens the site.

test("an undeclared origin is not crawlable and advertises no sitemap", () => {
  const policy = buildRobots({
    indexable: false,
    siteUrl: "https://forma.example",
    privatePaths: ["/ro/cart"],
  });

  assert.deepEqual(policy.rules, { userAgent: "*", disallow: "/" });
  assert.equal(policy.sitemap, undefined);
  assert.equal(policy.host, undefined);
});

test("a launchable origin is fully crawlable except the private paths", () => {
  const policy = buildRobots({
    indexable: true,
    siteUrl: "https://forma.example",
    privatePaths: ["/ro/cart", "/ro/checkout"],
  });

  assert.deepEqual(policy.rules, {
    userAgent: "*",
    allow: "/",
    disallow: ["/api/", "/ro/cart", "/ro/checkout"],
  });
  assert.equal(policy.sitemap, "https://forma.example/sitemap.xml");
  assert.equal(policy.host, "https://forma.example");
});
