/**
 * `/search` URL state (PLAN.md §4.6, §9.5).
 *
 * The query string is the canonical state: the term and the page are crawlable
 * parameters a Server Component renders. This module is pure — no Medusa, no
 * Next imports — so the parsing and link-building rules are unit-tested without
 * a backend (`test/search-query.test.mjs`).
 *
 * The term normalisation deliberately mirrors `normalizeSearchTerm` in
 * `lib/catalog/shop-query.ts` (control characters stripped, whitespace
 * collapsed, 80-character ceiling). It is repeated rather than imported because
 * these pure modules are also loaded directly by `node --test`, which requires
 * explicit `.ts` extensions that the app's TypeScript config rejects; both
 * copies are pinned by their own tests.
 */

export const SEARCH_PAGE_SIZE = 12;
export const SEARCH_MAX_PAGE = 500;

export interface SearchQuery {
  q: string;
  page: number;
}

export type SearchSearchParams = Record<
  string,
  string | string[] | undefined
>;

const PAGE_PATTERN = /^\d{1,5}$/;
const MAX_QUERY_LENGTH = 80;

function firstValue(raw: string | string[] | undefined): string {
  const value = Array.isArray(raw) ? raw[0] : raw;
  // Search params arrive as strings, but callers also pass parsed values when
  // rebuilding state; accept both rather than throwing on a number.
  return (value === undefined || value === null ? "" : String(value)).trim();
}

/** Collapse whitespace, drop control characters, and bound the length. */
export function normalizeSearchTerm(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_QUERY_LENGTH);
}

/**
 * Parse the search query string. An empty term always means page 1: there is
 * nothing to page through, so a stray `?page=4` must not render as "page 4 of
 * nothing".
 */
export function parseSearchQuery(raw: SearchSearchParams): SearchQuery {
  const q = normalizeSearchTerm(firstValue(raw.q));
  const rawPage = firstValue(raw.page);
  const page = PAGE_PATTERN.test(rawPage)
    ? Math.min(Math.max(1, Number(rawPage)), SEARCH_MAX_PAGE)
    : 1;

  return { q, page: q ? page : 1 };
}

/** True when the visitor has not typed a term yet — the empty search state. */
export function searchIsEmpty(query: SearchQuery): boolean {
  return query.q.length === 0;
}

export function searchHref(
  query: SearchQuery,
  overrides: Partial<SearchQuery> = {},
): string {
  const merged = { ...query, ...overrides };
  const term = merged.q.trim();

  if (!term) return "/search";

  const params = new URLSearchParams({ q: term });
  if (merged.page > 1) params.set("page", String(merged.page));

  return `/search?${params.toString()}`;
}

export function searchPageCount(total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 1;
  return Math.max(1, Math.ceil(total / SEARCH_PAGE_SIZE));
}
