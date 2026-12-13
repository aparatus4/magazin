import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SEARCH_MAX_TERM_LENGTH,
  SEARCH_MIN_TERM_LENGTH,
  SEARCH_SUGGESTION_LIMIT,
  SEARCH_SUGGESTION_LIMIT_MAX,
  emptySuggestionsResponse,
  normalizeSuggestionTerm,
  parseSuggestionRequest,
  suggestionHref,
  toSuggestion,
  toSuggestions,
} from "../src/lib/search/request.ts";

const hit = (overrides = {}) => ({
  id: "product_prod_1",
  type: "product",
  handle: "halo-lamp",
  title: "Halo Lamp",
  categoryName: "Home & Living",
  availability: "ready",
  priceMinor: 45500,
  ...overrides,
});

// --- the term --------------------------------------------------------------

test("the term is collapsed and bounded like the search page", () => {
  assert.equal(normalizeSuggestionTerm("  halo   lamp  "), "halo lamp");
  assert.equal(normalizeSuggestionTerm("a\u0000b\u001fc\u007fd"), "a b c d");
  assert.equal(normalizeSuggestionTerm("x".repeat(200)).length, SEARCH_MAX_TERM_LENGTH);
});

test("an empty or one-character term is a valid empty request, not an error", () => {
  for (const q of ["", "   ", "h", "\u0000"]) {
    const parsed = parseSuggestionRequest({ q });
    assert.equal(parsed.ok, true);
    assert.equal(parsed.ok && parsed.request, null);
  }
});

test("a term at the minimum length is accepted", () => {
  const parsed = parseSuggestionRequest({ q: "h".repeat(SEARCH_MIN_TERM_LENGTH) });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.ok && parsed.request?.q, "h".repeat(SEARCH_MIN_TERM_LENGTH));
});

test("the term is normalised before it reaches the backend", () => {
  const parsed = parseSuggestionRequest({ q: "  halo   lamp " });
  assert.equal(parsed.ok && parsed.request?.q, "halo lamp");
});

// --- the page size ---------------------------------------------------------

test("the limit defaults and stays inside the closed range", () => {
  const byDefault = parseSuggestionRequest({ q: "lamp" });
  assert.equal(byDefault.ok && byDefault.request?.limit, SEARCH_SUGGESTION_LIMIT);

  const empty = parseSuggestionRequest({ q: "lamp", limit: "  " });
  assert.equal(empty.ok && empty.request?.limit, SEARCH_SUGGESTION_LIMIT);

  const max = parseSuggestionRequest({ q: "lamp", limit: String(SEARCH_SUGGESTION_LIMIT_MAX) });
  assert.equal(max.ok && max.request?.limit, SEARCH_SUGGESTION_LIMIT_MAX);
});

test("a malformed or out-of-range limit is rejected, not clamped", () => {
  for (const limit of ["0", "-1", "11", "abc", "1.5"]) {
    const parsed = parseSuggestionRequest({ q: "lamp", limit });
    assert.equal(parsed.ok, false, `limit ${limit} should be rejected`);
    assert.equal(parsed.ok === false && parsed.issues.length > 0, true);
  }
});

// --- hit mapping -----------------------------------------------------------

test("a well-formed hit becomes a minimal suggestion", () => {
  const suggestion = toSuggestion(hit());

  assert.deepEqual(suggestion, {
    id: "product_prod_1",
    type: "product",
    handle: "halo-lamp",
    title: "Halo Lamp",
    categoryName: "Home & Living",
    availability: "ready",
    priceMinor: 45500,
  });
});

test("unexpected fields are dropped instead of forwarded", () => {
  const suggestion = toSuggestion(
    hit({ description: "long copy", metadata: { internal: true } }),
  );

  assert.equal(suggestion !== null, true);
  assert.deepEqual(Object.keys(suggestion).sort(), [
    "availability",
    "categoryName",
    "handle",
    "id",
    "priceMinor",
    "title",
    "type",
  ]);
});

test("nullish option fields normalise to null", () => {
  const suggestion = toSuggestion(
    hit({ categoryName: null, availability: undefined, priceMinor: null }),
  );

  assert.equal(suggestion?.categoryName, null);
  assert.equal(suggestion?.availability, null);
  assert.equal(suggestion?.priceMinor, null);
});

test("a malformed hit is dropped, and the rest of the list survives", () => {
  const invalid = [
    hit({ title: "" }),
    hit({ handle: "Not A Slug" }),
    hit({ handle: "../etc/passwd" }),
    hit({ type: "quote" }),
    hit({ priceMinor: -1 }),
    hit({ priceMinor: 1.5 }),
    hit({ id: "" }),
    null,
    "string",
  ];

  for (const value of invalid) assert.equal(toSuggestion(value), null);

  const suggestions = toSuggestions([hit(), ...invalid, hit({ id: "product_prod_2" })]);
  assert.deepEqual(
    suggestions.map((suggestion) => suggestion.id),
    ["product_prod_1", "product_prod_2"],
  );
});

test("links follow the suggestion type", () => {
  assert.equal(suggestionHref(toSuggestion(hit())), "/products/halo-lamp");
  assert.equal(
    suggestionHref(toSuggestion(hit({ type: "category", handle: "home" }))),
    "/shop/home",
  );
});

// --- degraded responses ----------------------------------------------------

test("a degraded response is explicit about why it is empty", () => {
  assert.deepEqual(emptySuggestionsResponse("lamp", "unreachable"), {
    query: "lamp",
    available: false,
    reason: "unreachable",
    total: 0,
    tookMs: 0,
    suggestions: [],
  });

  assert.equal(emptySuggestionsResponse("", null).available, true);
});
