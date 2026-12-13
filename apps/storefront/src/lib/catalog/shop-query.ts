/**
 * `/shop` URL state (PLAN.md §4.6, §9.5).
 *
 * The query string is the canonical state: every filter, sort, page and search
 * term is a crawlable URL that a Server Component can render. This module is
 * pure — no Medusa, no Next imports — so the parsing and link-building rules
 * are unit-tested without a backend (`test/shop-query.test.mjs`).
 */

export const SHOP_PAGE_SIZE = 12;
export const SHOP_MAX_PAGE = 500;

export const SHOP_SORTS = [
  "featured",
  "newest",
  "price-asc",
  "price-desc",
  "title",
] as const;
export type ShopSort = (typeof SHOP_SORTS)[number];

/**
 * Availability comes from validated `metadata.forma.availability`; it is not a
 * Medusa-native filter, so the query layer only accepts it for catalogues it
 * can enumerate. The UI hides these chips past that ceiling.
 */
export const SHOP_AVAILABILITIES = ["ready", "made_to_order", "custom"] as const;
export type ShopAvailability = (typeof SHOP_AVAILABILITIES)[number];

export interface ShopQuery {
  q: string;
  category: string | null;
  availability: ShopAvailability | null;
  sort: ShopSort;
  page: number;
}

export type ShopSearchParams = Record<string, string | string[] | undefined>;

const HANDLE_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PAGE_PATTERN = /^\d{1,5}$/;
const MAX_QUERY_LENGTH = 80;
const MAX_HANDLE_LENGTH = 64;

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

function parseCategory(raw: string | string[] | undefined): string | null {
  const value = firstValue(raw).toLowerCase();
  if (!value || value.length > MAX_HANDLE_LENGTH) return null;
  return HANDLE_PATTERN.test(value) ? value : null;
}

function parseAvailability(
  raw: string | string[] | undefined,
): ShopAvailability | null {
  const value = firstValue(raw);
  return (SHOP_AVAILABILITIES as readonly string[]).includes(value)
    ? (value as ShopAvailability)
    : null;
}

function parseSort(raw: string | string[] | undefined): ShopSort {
  const value = firstValue(raw);
  return (SHOP_SORTS as readonly string[]).includes(value)
    ? (value as ShopSort)
    : "featured";
}

function parsePage(raw: string | string[] | undefined): number {
  const value = firstValue(raw);
  if (!PAGE_PATTERN.test(value)) return 1;

  const page = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(page) || page < 1) return 1;

  return Math.min(page, SHOP_MAX_PAGE);
}

/**
 * Unknown or malformed values are dropped rather than rejected: a stray
 * `?sort=cheapest` renders the default order instead of a 400, which keeps
 * shared links working after an option is renamed.
 */
export function parseShopQuery(input: ShopSearchParams): ShopQuery {
  return {
    q: normalizeSearchTerm(firstValue(input.q)),
    category: parseCategory(input.category),
    availability: parseAvailability(input.availability),
    sort: parseSort(input.sort),
    page: parsePage(input.page),
  };
}

/** Serialize state back into a locale-less href; defaults are omitted. */
export function shopHref(
  query: ShopQuery,
  patch: Partial<ShopQuery> = {},
): string {
  const merged: ShopQuery = { ...query, ...patch };
  const params = new URLSearchParams();

  if (merged.q) params.set("q", merged.q);
  if (merged.category) params.set("category", merged.category);
  if (merged.availability) params.set("availability", merged.availability);
  if (merged.sort !== "featured") params.set("sort", merged.sort);
  if (merged.page > 1) params.set("page", String(merged.page));

  const search = params.toString();
  return search ? `/shop?${search}` : "/shop";
}

/** True when nothing narrows the catalogue — the bare `/shop` page. */
export function isDefaultShopQuery(query: ShopQuery): boolean {
  return (
    !query.q &&
    !query.category &&
    !query.availability &&
    query.sort === "featured" &&
    query.page === 1
  );
}

/**
 * A search or filter URL is a thin duplicate of `/shop`, so it stays out of the
 * index (PLAN.md §4.6). Sorting and paging alone do not make a page thin.
 */
export function shopQueryIsIndexable(query: ShopQuery): boolean {
  return !query.q && !query.category && !query.availability;
}

export function shopPageCount(total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 1;
  return Math.max(1, Math.ceil(total / SHOP_PAGE_SIZE));
}

/**
 * Page numbers to render: the first and last page, the current page plus or
 * minus two, and a `"gap"` marker where numbers are skipped. Kept here so the
 * pagination component has no ad-hoc slicing to get wrong.
 */
export function shopPageWindow(
  page: number,
  pageCount: number,
): Array<number | "gap"> {
  const total = Math.max(1, pageCount);
  const current = Math.min(Math.max(1, page), total);

  // A short series fits without gaps, and a lone gap for one hidden number is
  // harder to read than the number itself.
  if (total <= 7) {
    return Array.from({ length: total }, (_, index) => index + 1);
  }

  const shown = new Set<number>([1, total]);

  for (let candidate = current - 2; candidate <= current + 2; candidate += 1) {
    if (candidate >= 1 && candidate <= total) shown.add(candidate);
  }

  const pages = [...shown].sort((a, b) => a - b);
  const window: Array<number | "gap"> = [];

  pages.forEach((value, index) => {
    const previous = pages[index - 1];
    if (index > 0 && previous !== undefined && value - previous > 1) {
      window.push("gap");
    }
    window.push(value);
  });

  return window;
}
