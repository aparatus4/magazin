import { searchCatalogue } from "@/lib/search/meilisearch.server";
import {
  emptySuggestionsResponse,
  parseSuggestionRequest,
} from "@/lib/search/request";

/**
 * Same-origin suggestion endpoint for the search overlay (PLAN.md §9.5).
 *
 * The browser never talks to Meilisearch: the API key is server-only, and this
 * handler is the one place where a visitor's term becomes a query. Both inputs
 * are bounded by `lib/search/request.ts` (80-character term, 1–10 results), and
 * every response is `no-store` because a suggestion list is per-term state.
 *
 * A degraded search answers 200 with `available: false` and a reason, so the
 * overlay can stay silent instead of rendering an error next to a working
 * search form. Only a malformed request is a 4xx.
 */

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
    },
  });

export function POST() {
  return json(405, { error: "method not allowed" });
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);

  const parsed = parseSuggestionRequest({
    q: searchParams.get("q"),
    limit: searchParams.get("limit"),
  });

  if (!parsed.ok) {
    return json(400, {
      error: "invalid request",
      // Field paths and reasons only: never echo a value back.
      issues: parsed.issues,
    });
  }

  if (!parsed.request) return json(200, emptySuggestionsResponse("", null));

  return json(200, await searchCatalogue(parsed.request));
}
