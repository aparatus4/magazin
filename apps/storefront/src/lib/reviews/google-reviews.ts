import "server-only";

import { cacheLife, cacheTag } from "next/cache";

import { getGoogleReviewsConfig } from "@/lib/env";

import {
  buildPlaceDetailsUrl,
  GOOGLE_PLACE_FIELDS,
  mapPlaceDetails,
  type GoogleReviewsData,
} from "@forma/contracts/google-reviews";

/**
 * The one cached read behind the attributed Google band (§9.8 item 2614).
 *
 * Two properties matter here beyond "fetch and map":
 *
 * 1. **`use cache` + a short life.** Places answers are cached for hours, well
 *    inside the 30-day ceiling the policy sets, and the values are re-read on
 *    expiry rather than stored in a row — so a review edited or deleted on
 *    Google eventually disappears from this page, which is the point.
 * 2. **A failure is an empty band, never an error page.** A missing place, an
 *    expired key, a quota refusal or Google being down all return null: the
 *    verified reviews above keep rendering. `verify:env` is where a
 *    half-configured pair is reported.
 *
 * The Places key travels in a header, never in the URL, so it cannot end up in
 * a cache key, a log line or an error message.
 */

export const GOOGLE_REVIEWS_TAG = "reviews:google";

const languageFor = (locale: string): string => (locale === "ro" ? "ro" : "en");

async function readGoogleReviews(locale: string): Promise<GoogleReviewsData | null> {
  "use cache";
  cacheLife("hours");
  cacheTag(GOOGLE_REVIEWS_TAG);

  const config = getGoogleReviewsConfig();
  if (!config) return null;

  try {
    const url = buildPlaceDetailsUrl({
      placeId: config.placeId,
      languageCode: languageFor(locale),
      baseUrl: config.baseUrl ?? undefined,
    });

    const response = await fetch(url, {
      headers: {
        accept: "application/json",
        "X-Goog-Api-Key": config.apiKey,
        "X-Goog-FieldMask": GOOGLE_PLACE_FIELDS,
      },
    });
    if (!response.ok) return null;

    return mapPlaceDetails(await response.json());
  } catch {
    // A refused key, a quota answer, a network failure: no band, not no page.
    return null;
  }
}

/** The attributed band's data, or null when Google is unconfigured or unusable. */
export async function getGoogleReviews(locale: string): Promise<GoogleReviewsData | null> {
  return readGoogleReviews(languageFor(locale));
}
