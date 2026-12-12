import { z } from "zod";

/**
 * Suggestion request/response contract for `GET /api/search` (PLAN.md §9.5).
 *
 * The search overlay is a browser caller, so every field is bounded here: the
 * term is normalised exactly like the `/search` page's (`lib/search/query.ts`)
 * and the page size is a small closed range. The response is a minimal DTO —
 * handle, title, category and price — never the indexed document, so a
 * suggestion cannot leak internal fields or a full description.
 *
 * Pure module: no Meilisearch, no `server-only`, no environment reads, so the
 * bounds and the hit mapping are unit-tested (`test/search-request.test.mjs`).
 */

export const SEARCH_MAX_TERM_LENGTH = 80;
export const SEARCH_SUGGESTION_LIMIT = 6;
export const SEARCH_SUGGESTION_LIMIT_MAX = 10;
/** Below this many characters a typeahead is noise, not a search. */
export const SEARCH_MIN_TERM_LENGTH = 2;

/**
 * Same rule as `normalizeSearchTerm` in `lib/search/query.ts`: control
 * characters become spaces, whitespace collapses, the result is capped. Kept
 * local because these pure modules are loaded directly by `node --test`, which
 * needs explicit `.ts` specifiers the app's TypeScript config rejects.
 */
export function normalizeSuggestionTerm(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, SEARCH_MAX_TERM_LENGTH);
}

const limitSchema = z.coerce
  .number()
  .int()
  .min(1)
  .max(SEARCH_SUGGESTION_LIMIT_MAX);

export const suggestionRequestSchema = z.strictObject({
  q: z
    .string()
    .transform(normalizeSuggestionTerm)
    .refine((value) => value.length >= SEARCH_MIN_TERM_LENGTH, {
      message: `must be at least ${SEARCH_MIN_TERM_LENGTH} characters after trimming`,
    }),
  limit: limitSchema.default(SEARCH_SUGGESTION_LIMIT),
});

export type SuggestionRequest = z.infer<typeof suggestionRequestSchema>;

export interface SuggestionRequestInput {
  q?: string | null;
  limit?: string | null;
}

export interface RequestIssue {
  path: string;
  message: string;
}

export type SuggestionRequestResult =
  /** Nothing typed yet: a valid, empty request rather than an error. */
  | { ok: true; request: SuggestionRequest | null }
  | { ok: false; issues: RequestIssue[] };

/**
 * Parse what arrived on the query string.
 *
 * A short term is not an error: a typeahead that has just been cleared, or is
 * one character in, legitimately has nothing to suggest, so it answers with an
 * empty request. A malformed page size *is* an error, because silently
 * clamping it would hide a broken caller.
 */
export function parseSuggestionRequest(
  input: SuggestionRequestInput,
): SuggestionRequestResult {
  const rawTerm = input.q ?? "";
  const term = normalizeSuggestionTerm(rawTerm);
  const rawLimit = (input.limit ?? "").trim();

  if (term.length < SEARCH_MIN_TERM_LENGTH) return { ok: true, request: null };

  const parsed = suggestionRequestSchema.safeParse({
    q: rawTerm,
    limit: rawLimit === "" ? undefined : rawLimit,
  });

  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join(".") || "(query)",
        message: issue.message,
      })),
    };
  }

  return { ok: true, request: parsed.data };
}

const handleSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,127}$/, "must be a slug");

/**
 * What a Meilisearch hit must look like before it reaches the browser. The
 * index is written by this app, but a partially migrated index or a manual
 * write could still hold a malformed record; the DTO fails closed per hit
 * instead of failing the whole response.
 */
export const suggestionHitSchema = z.object({
  id: z.string().min(1).max(128),
  type: z.enum(["product", "category"]),
  handle: handleSchema,
  title: z.string().trim().min(1).max(200),
  categoryName: z.string().trim().max(120).nullish(),
  availability: z.string().trim().max(40).nullish(),
  priceMinor: z.number().int().nonnegative().nullish(),
});

export type SearchSuggestion = {
  id: string;
  type: "product" | "category";
  handle: string;
  title: string;
  categoryName: string | null;
  availability: string | null;
  priceMinor: number | null;
};

export function toSuggestion(hit: unknown): SearchSuggestion | null {
  const parsed = suggestionHitSchema.safeParse(hit);
  if (!parsed.success) return null;

  const value = parsed.data;

  return {
    id: value.id,
    type: value.type,
    handle: value.handle,
    title: value.title,
    categoryName: value.categoryName ?? null,
    availability: value.availability ?? null,
    priceMinor: value.priceMinor ?? null,
  };
}

export function toSuggestions(hits: readonly unknown[]): SearchSuggestion[] {
  const suggestions: SearchSuggestion[] = [];

  for (const hit of hits) {
    const suggestion = toSuggestion(hit);
    if (suggestion) suggestions.push(suggestion);
  }

  return suggestions;
}

/** Locale-relative link; the caller's `Link` adds the `/{locale}` prefix. */
export function suggestionHref(suggestion: SearchSuggestion): string {
  return suggestion.type === "category"
    ? `/shop/${suggestion.handle}`
    : `/products/${suggestion.handle}`;
}

/** Why a suggestion request could not be answered. */
export type SearchUnavailableReason =
  | "disabled"
  | "unreachable"
  | "unindexed"
  | "rejected";

export interface SearchSuggestionsResponse {
  query: string;
  available: boolean;
  reason: SearchUnavailableReason | null;
  total: number;
  tookMs: number;
  suggestions: SearchSuggestion[];
}

export function emptySuggestionsResponse(
  query: string,
  reason: SearchUnavailableReason | null,
): SearchSuggestionsResponse {
  return {
    query,
    available: reason === null,
    reason,
    total: 0,
    tookMs: 0,
    suggestions: [],
  };
}
