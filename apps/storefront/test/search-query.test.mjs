import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SEARCH_MAX_PAGE,
  SEARCH_PAGE_SIZE,
  normalizeSearchTerm,
  parseSearchQuery,
  searchHref,
  searchIsEmpty,
  searchPageCount,
} from "../src/lib/search/query.ts";

// --- parsing ---------------------------------------------------------------

test("a bare search URL parses to the empty state", () => {
  assert.deepEqual(parseSearchQuery({}), { q: "", page: 1 });
  assert.equal(searchIsEmpty(parseSearchQuery({})), true);
});

test("the term is trimmed and collapsed", () => {
  assert.equal(parseSearchQuery({ q: "  halo   lamp  " }).q, "halo lamp");
  assert.equal(parseSearchQuery({ q: ["lamp", "vase"] }).q, "lamp");
});

test("control characters are stripped and the term is capped at 80 characters", () => {
  const parsed = parseSearchQuery({ q: "a\u0000b\u001fc\u007fd" });
  assert.equal(parsed.q, "a b c d");
  assert.equal(normalizeSearchTerm("x".repeat(120)).length, 80);
});

test("a page without a term is not a page", () => {
  assert.deepEqual(parseSearchQuery({ page: "4" }), { q: "", page: 1 });
});

test("page parsing accepts digits and rejects everything else", () => {
  assert.equal(parseSearchQuery({ q: "lamp", page: "3" }).page, 3);
  assert.equal(parseSearchQuery({ q: "lamp", page: "0" }).page, 1);
  assert.equal(parseSearchQuery({ q: "lamp", page: "-2" }).page, 1);
  assert.equal(parseSearchQuery({ q: "lamp", page: "abc" }).page, 1);
  assert.equal(
    parseSearchQuery({ q: "lamp", page: "99999" }).page,
    SEARCH_MAX_PAGE,
  );
  // Six digits fail the pattern outright, exactly like the shop parser.
  assert.equal(parseSearchQuery({ q: "lamp", page: "999999" }).page, 1);
});

// --- links -----------------------------------------------------------------

test("an empty query links to the bare search route", () => {
  assert.equal(searchHref({ q: "", page: 1 }), "/search");
  assert.equal(searchHref({ q: "   ", page: 3 }), "/search");
});

test("a term is form-encoded and page 1 is omitted", () => {
  assert.equal(searchHref({ q: "halo lamp", page: 1 }), "/search?q=halo+lamp");
  assert.equal(
    searchHref({ q: "halo lamp", page: 2 }),
    "/search?q=halo+lamp&page=2",
  );
});

test("overrides rebuild the link without mutating the input", () => {
  const query = { q: "lamp", page: 2 };
  assert.equal(searchHref(query, { page: 1 }), "/search?q=lamp");
  assert.equal(searchHref(query, { q: "vase" }), "/search?q=vase&page=2");
  assert.deepEqual(query, { q: "lamp", page: 2 });
});

// --- paging ----------------------------------------------------------------

test("page count follows the page size and never drops below one", () => {
  assert.equal(searchPageCount(0), 1);
  assert.equal(searchPageCount(-5), 1);
  assert.equal(searchPageCount(Number.NaN), 1);
  assert.equal(searchPageCount(1), 1);
  assert.equal(searchPageCount(SEARCH_PAGE_SIZE), 1);
  assert.equal(searchPageCount(SEARCH_PAGE_SIZE + 1), 2);
});