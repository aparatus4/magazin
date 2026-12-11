/**
 * The attributed Google reviews band on `/reviews` (§9.8 item 2614).
 *
 * It lives in `@forma/contracts` for one reason: the environment gate and the
 * mapper must agree on what a Google place id is. `isGooglePlaceId` is imported
 * by the storefront's env schema (so `verify:env` reports half a pair) and by
 * `buildPlaceDetailsUrl` (so a malformed id cannot become a request), and one
 * definition is what keeps those two from drifting.
 *
 * The rules the band obeys:
 *
 * 1. **Attribution is the price of showing them.** Every card names its author
 *    through Google and the band links to the place profile; a review with no
 *    author, no text or no rating is dropped instead of being rendered with a
 *    placeholder. A document we cannot attribute (no `googleMapsUri`) is
 *    refused whole.
 * 2. **Never mixed into a rating.** The band's place rating is display-only: it
 *    does not enter `/reviews`' average, its distribution, a product's star
 *    band, or any structured data — those numbers describe reviews collected
 *    on this site, and mixing two populations would make them all half-true.
 * 3. **Caching is bounded by the Places policy** (30 days). This module pins
 *    six hours, and the values are re-read rather than stored on a row.
 * 4. **Off unless configured.** The place belongs to the studio; without both
 *    `GOOGLE_PLACE_ID` and `GOOGLE_PLACES_API_KEY` nothing is fetched and
 *    nothing renders.
 *
 * Everything here is pure: no env reads, no network, no clock.
 */

/** How long a Places answer may be reused (policy ceiling: 30 days). */
export const GOOGLE_REVIEWS_CACHE_SECONDS = 6 * 60 * 60;

/** The Places policy's own ceiling, exported so a caller cannot exceed it. */
export const GOOGLE_REVIEWS_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

/** Five is what the profile itself shows; more is not an improvement. */
export const GOOGLE_REVIEWS_MAX_ITEMS = 5;

/**
 * The field mask. Both halves are load-bearing: without `reviews` there is
 * nothing to show, and without `googleMapsUri`/`displayName` the band cannot
 * attribute what it shows, so the mapper refuses the answer.
 */
export const GOOGLE_PLACE_FIELDS = [
  "displayName",
  "rating",
  "userRatingCount",
  "googleMapsUri",
  "reviews",
].join(",");

export interface GoogleReviewItem {
  /** The author's display name, as Google returns it. Never invented. */
  author: string;
  /** The author's own Google profile link, when Google supplies one. */
  authorUrl: string | null;
  rating: number;
  text: string;
  /** Google's own relative wording ("acum 3 luni"), shown verbatim. */
  relativeTime: string | null;
  /** RFC 3339, used only as a `<time datetime>` value. */
  publishTime: string | null;
}

export interface GoogleReviewsData {
  /** The place's own name, e.g. the studio's Google Business Profile name. */
  placeName: string | null;
  overallRating: number | null;
  totalCount: number | null;
  /** The profile link the band attributes the reviews to. */
  mapsUrl: string;
  reviews: GoogleReviewItem[];
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const asText = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
};

/** A rating is a number in 1..5; anything else is not a rating. */
const asRating = (value: unknown): number | null => {
  const rating = typeof value === "number" ? value : Number.NaN;
  if (!Number.isFinite(rating) || rating < 1 || rating > 5) return null;
  return rating;
};

/** An average is a number in 0..5 (Places allows 0 for "no ratings"). */
const asAverage = (value: unknown): number | null => {
  const rating = typeof value === "number" ? value : Number.NaN;
  if (!Number.isFinite(rating) || rating < 0 || rating > 5) return null;
  return rating;
};

const asCount = (value: unknown): number | null => {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return null;
  return value;
};

/**
 * Places API v1 returns `displayName: { text, languageCode }`, but a future
 * field-mask change or an older shape may hand back a bare string; both are
 * accepted, anything else is not a name.
 */
const readDisplayName = (value: unknown): string | null => {
  if (typeof value === "string") return asText(value);
  const record = asRecord(value);
  return record ? asText(record.text) : null;
};

/**
 * Only a Google link may be shown as the attribution. Regex-based rather than
 * `new URL(...)`: `packages/contracts` is imported by the browser bundle, so it
 * must not depend on a `URL` global or on Node types (the same rule
 * `isAllowedUploadUrl` follows).
 */
const hostOf = (value: string): string | null => {
  const match = /^https:\/\/([^\s/?#]+)/i.exec(value);
  if (!match) return null;
  const authority = (match[1] ?? "").toLowerCase();
  const at = authority.lastIndexOf("@");
  const hostPort = at >= 0 ? authority.slice(at + 1) : authority;
  const host = hostPort.split(":")[0] ?? "";
  return host === "" ? null : host;
};

export const isGoogleMapsUrl = (value: string): boolean => {
  const host = hostOf(value.trim());
  if (!host) return false;
  return host === "google.com" || host.endsWith(".google.com");
};

/** A place id as Places v1 accepts it, with or without its `places/` prefix. */
export const isGooglePlaceId = (value: string): boolean =>
  /^(places\/)?[A-Za-z0-9_-]{10,200}$/.test(value.trim());

/**
 * The `places.get` URL. The key is **not** part of it: Places v1 takes it in an
 * `X-Goog-Api-Key` header, so a URL that ends up in a log or an error message
 * carries no credential.
 */
export function buildPlaceDetailsUrl({
  placeId,
  languageCode,
  baseUrl = "https://places.googleapis.com",
}: {
  placeId: string;
  languageCode: string;
  /**
   * Origin override, for the development stub only. The storefront's env schema
   * accepts it in development and never in production, so a deployed band always
   * talks to Google — the same loopback exception the private-media pipeline
   * makes for its local S3 gateway.
   */
  baseUrl?: string;
}): string {
  if (!isGooglePlaceId(placeId)) {
    throw new Error("buildPlaceDetailsUrl: a Google place id is required");
  }
  const id = placeId.trim();
  const path = id.startsWith("places/") ? id : `places/${id}`;
  return `${baseUrl.replace(/\/+$/, "")}/v1/${path}?languageCode=${encodeURIComponent(
    languageCode,
  )}`;
}

/**
 * Maps one `places.get` answer. Returns null when the document cannot support
 * an attributed band — a non-object, no profile link, or not one usable review.
 */
export function mapPlaceDetails(document: unknown): GoogleReviewsData | null {
  const place = asRecord(document);
  if (!place) return null;

  const mapsUrl = asText(place.googleMapsUri);
  if (!mapsUrl || !isGoogleMapsUrl(mapsUrl)) return null;

  const rawReviews = Array.isArray(place.reviews) ? place.reviews : [];
  const reviews: GoogleReviewItem[] = [];

  for (const entry of rawReviews) {
    if (reviews.length >= GOOGLE_REVIEWS_MAX_ITEMS) break;

    const review = asRecord(entry);
    if (!review) continue;

    const attribution = asRecord(review.authorAttribution);
    const author = attribution ? asText(attribution.displayName) : null;
    if (!author) continue;

    // v1 nests the body as `text: { text, languageCode }`; an older shape may be
    // a plain string. `originalText` is the untranslated fallback.
    const text =
      asText(asRecord(review.text)?.text) ??
      asText(review.text) ??
      asText(asRecord(review.originalText)?.text);

    const rating = asRating(review.rating);
    if (!text || rating === null) continue;

    const authorUri = attribution ? asText(attribution.uri) : null;
    const publishTime = asText(review.publishTime);

    reviews.push({
      author,
      authorUrl: authorUri && isGoogleMapsUrl(authorUri) ? authorUri : null,
      rating,
      text,
      relativeTime: asText(review.relativePublishTimeDescription),
      publishTime: publishTime && !Number.isNaN(Date.parse(publishTime)) ? publishTime : null,
    });
  }

  if (reviews.length === 0) return null;

  return {
    placeName: readDisplayName(place.displayName),
    overallRating: asAverage(place.rating),
    totalCount: asCount(place.userRatingCount),
    mapsUrl,
    reviews,
  };
}
