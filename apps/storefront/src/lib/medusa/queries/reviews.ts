import "server-only";

import { cacheLife } from "next/cache";
import {
  emptyRatingSummary,
  type PublicReview,
  type RatingSummary,
} from "@forma/contracts/review";
import { getMedusaClient } from "../sdk.server";

/**
 * Published reviews, read from the Store API (§9.8 item 6).
 *
 * Two rules, both the catalogue's:
 *
 * 1. **A read failure is an empty page, not an error page.** Medusa being down
 *    must not take `/reviews` or a product page with it; the page says nothing
 *    has been published yet rather than showing a 500.
 * 2. **The API decides what is public.** This module never filters by status:
 *    the route only returns `published` rows, so there is no way for a pending
 *    review to reach a page through a client-side mistake.
 *
 * Cached for minutes rather than hours: publishing is a staff action with no
 * revalidation webhook of its own yet, and a review that appears within a few
 * minutes is honest. Once the admin board ships a signed clear, this becomes a
 * tag.
 */

const REVIEW_CACHE = { stale: 300, revalidate: 300, expire: 3600 } as const;

type ReviewListResponse = {
  reviews?: PublicReview[];
  count?: number;
};

type SummaryResponse = {
  overall?: RatingSummary | null;
  products?: Record<string, RatingSummary>;
};

export async function listPublishedReviews(options: {
  productId?: string | null;
  limit?: number;
  offset?: number;
} = {}): Promise<{ reviews: PublicReview[]; count: number }> {
  "use cache";
  cacheLife(REVIEW_CACHE);

  try {
    const client = getMedusaClient();
    const response = await client.client.fetch<ReviewListResponse>(
      "/store/custom/reviews",
      {
        method: "GET",
        query: {
          ...(options.productId ? { product_id: options.productId } : {}),
          limit: options.limit ?? 12,
          offset: options.offset ?? 0,
        },
      },
    );

    return {
      reviews: Array.isArray(response.reviews) ? response.reviews : [],
      count: typeof response.count === "number" ? response.count : 0,
    };
  } catch {
    return { reviews: [], count: 0 };
  }
}

export async function getOverallRating(): Promise<RatingSummary> {
  "use cache";
  cacheLife(REVIEW_CACHE);

  try {
    const client = getMedusaClient();
    const response = await client.client.fetch<SummaryResponse>(
      "/store/custom/reviews/summary",
      { method: "GET" },
    );
    return response.overall ?? emptyRatingSummary();
  } catch {
    return emptyRatingSummary();
  }
}

export async function getRatingSummaries(
  productIds: string[],
): Promise<Record<string, RatingSummary>> {
  "use cache";
  cacheLife(REVIEW_CACHE);

  const unique = [...new Set(productIds.filter(Boolean))].slice(0, 24);
  if (unique.length === 0) return {};

  try {
    const client = getMedusaClient();
    const response = await client.client.fetch<SummaryResponse>(
      "/store/custom/reviews/summary",
      { method: "GET", query: { product_ids: unique.join(",") } },
    );
    return response.products ?? {};
  } catch {
    return {};
  }
}

export async function getRatingSummaryForProduct(
  productId: string,
): Promise<RatingSummary> {
  const summaries = await getRatingSummaries([productId]);
  return summaries[productId] ?? emptyRatingSummary();
}
