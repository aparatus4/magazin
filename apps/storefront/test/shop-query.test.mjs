import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SHOP_MAX_PAGE,
  SHOP_PAGE_SIZE,
  isDefaultShopQuery,
  normalizeSearchTerm,
  parseShopQuery,
  shopHref,
  shopPageCount,
  shopPageWindow,
  shopQueryIsIndexable,
} from "../src/lib/catalog/shop-query.ts";

// --- parsing ---------------------------------------------------------------

test("a bare shop URL parses to the default state", () => {
  assert.deepEqual(parseShopQuery({}), {
    q: "",
    category: null,
    availability: null,
    sort: "featured",
    page: 1,
  });
});

test("the search term is trimmed, collapsed, and bounded", () => {
  assert.equal(normalizeSearchTerm("  möbius   vase  "), "möbius vase");
  assert.equal(normalizeSearchTerm("a\u0000b\u001fc"), "a b c");
  assert.equal(normalizeSearchTerm("x".repeat(200)).length, 80);
  assert.equal(parseShopQuery({ q: ["  lamp ", "ignored"] }).q, "lamp");
});

test("only real category handles survive", () => {
  for (const handle of ["home", "home-vases", "art"]) {
    assert.equal(parseShopQuery({ category: handle }).category, handle);
  }

  for (const handle of ["", "Home Produse", "../etc", "home_vases", "-home", "a".repeat(65)]) {
    assert.equal(parseShopQuery({ category: handle }).category, null, handle);
  }
});

test("an unknown availability or sort falls back instead of throwing", () => {
  assert.equal(parseShopQuery({ availability: "ready" }).availability, "ready");
  assert.equal(parseShopQuery({ availability: "shipped" }).availability, null);
  assert.equal(parseShopQuery({ sort: "price-asc" }).sort, "price-asc");
  assert.equal(parseShopQuery({ sort: "cheapest" }).sort, "featured");
});

test("page accepts digits only, clamps to one, and caps the maximum", () => {
  assert.equal(parseShopQuery({ page: "3" }).page, 3);
  assert.equal(parseShopQuery({ page: "0" }).page, 1);
  assert.equal(parseShopQuery({ page: "-2" }).page, 1);
  assert.equal(parseShopQuery({ page: "abc" }).page, 1);
  assert.equal(parseShopQuery({ page: "2.5" }).page, 1);
  assert.equal(parseShopQuery({ page: "99999" }).page, SHOP_MAX_PAGE);
});

// --- hrefs -----------------------------------------------------------------

test("defaults are omitted from the generated URL", () => {
  const query = parseShopQuery({});

  assert.equal(shopHref(query), "/shop");
  assert.equal(shopHref(query, { q: "" }), "/shop");
  assert.equal(shopHref(query, { sort: "featured" }), "/shop");
  assert.equal(shopHref(query, { page: 1 }), "/shop");
});

test("filters, sort, and page round-trip through the URL", () => {
  const query = parseShopQuery({
    q: "möbius vase",
    category: "home",
    availability: "ready",
    sort: "price-desc",
    page: "2",
  });

  const href = shopHref(query);

  assert.equal(
    href,
    "/shop?q=m%C3%B6bius+vase&category=home&availability=ready&sort=price-desc&page=2",
  );
  assert.deepEqual(parseShopQuery(Object.fromEntries(new URL(href, "https://x").searchParams)), query);
});

test("a patch replaces one field and keeps the rest", () => {
  const query = parseShopQuery({ q: "lamp", category: "home", sort: "title", page: 3 });

  assert.equal(shopHref(query, { page: 1 }), "/shop?q=lamp&category=home&sort=title");
  assert.equal(shopHref(query, { category: null }), "/shop?q=lamp&sort=title&page=3");
});

// --- indexing and pagination ----------------------------------------------

test("search and filter URLs are not indexable", () => {
  assert.equal(shopQueryIsIndexable(parseShopQuery({})), true);
  assert.equal(shopQueryIsIndexable(parseShopQuery({ sort: "newest", page: "2" })), true);
  assert.equal(shopQueryIsIndexable(parseShopQuery({ q: "vase" })), false);
  assert.equal(shopQueryIsIndexable(parseShopQuery({ category: "home" })), false);
  assert.equal(shopQueryIsIndexable(parseShopQuery({ availability: "ready" })), false);
});

test("isDefaultShopQuery only accepts the untouched catalogue", () => {
  assert.equal(isDefaultShopQuery(parseShopQuery({})), true);
  assert.equal(isDefaultShopQuery(parseShopQuery({ page: "2" })), false);
  assert.equal(isDefaultShopQuery(parseShopQuery({ sort: "title" })), false);
});

test("page count follows the page size", () => {
  assert.equal(SHOP_PAGE_SIZE, 12);
  assert.equal(shopPageCount(0), 1);
  assert.equal(shopPageCount(12), 1);
  assert.equal(shopPageCount(13), 2);
  assert.equal(shopPageCount(25), 3);
});

test("the page window keeps the first, last, and current pages", () => {
  assert.deepEqual(shopPageWindow(1, 1), [1]);
  assert.deepEqual(shopPageWindow(1, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(shopPageWindow(1, 20), [1, 2, 3, "gap", 20]);
  assert.deepEqual(shopPageWindow(10, 20), [1, "gap", 8, 9, 10, 11, 12, "gap", 20]);
  assert.deepEqual(shopPageWindow(20, 20), [1, "gap", 18, 19, 20]);
});
