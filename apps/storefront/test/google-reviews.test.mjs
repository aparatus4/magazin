/**
 * The attributed Google band's rules (§9.8 item 2614).
 *
 * These cases pin the two things that make the band honest: it shows only a
 * review it can attribute (author, text, rating, and a Google profile to point
 * at), and it never reaches further than a bounded, expiring read. The live
 * request is not made here — no studio profile is configured in this checkout —
 * so the URL, the field mask and the mapper are what the suite holds to account.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildPlaceDetailsUrl,
  GOOGLE_PLACE_FIELDS,
  GOOGLE_REVIEWS_CACHE_SECONDS,
  GOOGLE_REVIEWS_MAX_AGE_SECONDS,
  GOOGLE_REVIEWS_MAX_ITEMS,
  isGoogleMapsUrl,
  isGooglePlaceId,
  mapPlaceDetails,
} from "@forma/contracts/google-reviews";

/** A Places API v1 answer shaped the way the field mask asks for it. */
const placeDocument = () => ({
  displayName: { text: "FORMA Atelier", languageCode: "ro" },
  rating: 4.7,
  userRatingCount: 31,
  googleMapsUri: "https://maps.google.com/?cid=1234567890",
  reviews: [
    {
      authorAttribution: {
        displayName: "Ana M.",
        uri: "https://www.google.com/maps/contrib/1",
      },
      rating: 5,
      text: { text: "Bustul a ieșit exact cum ne-am dorit.", languageCode: "ro" },
      relativePublishTimeDescription: "acum 2 luni",
      publishTime: "2026-10-02T09:12:00Z",
    },
    {
      authorAttribution: { displayName: "Radu" },
      rating: 4,
      text: { text: "Livrare promptă, ambalaj solid." },
      relativePublishTimeDescription: "acum 3 luni",
    },
  ],
});

test("the request URL carries the place, the language and no key", () => {
  const url = buildPlaceDetailsUrl({ placeId: "ChIJ1234567890abc", languageCode: "ro" });

  assert.equal(
    url,
    "https://places.googleapis.com/v1/places/ChIJ1234567890abc?languageCode=ro",
  );
  // The key travels in a header, so it must not appear anywhere in the URL.
  assert.equal(url.includes("key"), false);
});

test("a place id may already carry the v1 prefix", () => {
  const url = buildPlaceDetailsUrl({ placeId: "places/ChIJ1234567890abc", languageCode: "en" });

  assert.equal(
    url,
    "https://places.googleapis.com/v1/places/ChIJ1234567890abc?languageCode=en",
  );
});

test("the v1 prefix is stripped and re-added exactly once", () => {
  assert.ok(isGooglePlaceId("ChIJ1234567890abc"));
  assert.ok(isGooglePlaceId("places/ChIJ1234567890abc"));
  assert.equal(isGooglePlaceId(""), false);
  assert.equal(isGooglePlaceId("short"), false);
  assert.equal(isGooglePlaceId("../../secrets"), false);
  assert.throws(() => buildPlaceDetailsUrl({ placeId: "no", languageCode: "ro" }));
});

test("the field mask asks for the attribution fields, not just the reviews", () => {
  const fields = GOOGLE_PLACE_FIELDS.split(",");

  for (const field of ["reviews", "googleMapsUri", "displayName", "rating", "userRatingCount"]) {
    assert.ok(fields.includes(field), `missing ${field}`);
  }
});

test("only a Google link may be used as attribution", () => {
  assert.ok(isGoogleMapsUrl("https://maps.google.com/?cid=1"));
  assert.ok(isGoogleMapsUrl("https://www.google.com/maps/place/x"));
  assert.equal(isGoogleMapsUrl("https://google.com.evil.test/maps"), false);
  assert.equal(isGoogleMapsUrl("http://maps.google.com/?cid=1"), false);
  assert.equal(isGoogleMapsUrl("not a url"), false);
});

test("a full answer maps to the band's shape", () => {
  const data = mapPlaceDetails(placeDocument());

  assert.ok(data);
  assert.equal(data.placeName, "FORMA Atelier");
  assert.equal(data.overallRating, 4.7);
  assert.equal(data.totalCount, 31);
  assert.equal(data.mapsUrl, "https://maps.google.com/?cid=1234567890");
  assert.equal(data.reviews.length, 2);

  const [first, second] = data.reviews;
  assert.equal(first.author, "Ana M.");
  assert.equal(first.authorUrl, "https://www.google.com/maps/contrib/1");
  assert.equal(first.rating, 5);
  assert.equal(first.text, "Bustul a ieșit exact cum ne-am dorit.");
  assert.equal(first.relativeTime, "acum 2 luni");
  assert.equal(first.publishTime, "2026-10-02T09:12:00Z");
  // An absent author link is absent, not empty.
  assert.equal(second.authorUrl, null);
  assert.equal(second.publishTime, null);
});

test("a review that cannot be attributed is dropped, not filled in", () => {
  const document = placeDocument();
  document.reviews[0].authorAttribution = { displayName: "   " };

  const data = mapPlaceDetails(document);
  assert.ok(data);
  assert.deepEqual(
    data.reviews.map((review) => review.author),
    ["Radu"],
  );
});

test("a review with no text or no usable rating is dropped", () => {
  const document = placeDocument();
  document.reviews[0].text = { text: "" };
  document.reviews[1].rating = 0;

  assert.equal(mapPlaceDetails(document), null);
});

test("a rating outside one to five is not a rating", () => {
  const document = placeDocument();
  document.reviews[0].rating = 6;

  const data = mapPlaceDetails(document);
  assert.ok(data);
  assert.deepEqual(
    data.reviews.map((review) => review.rating),
    [4],
  );
});

test("at most five reviews are rendered", () => {
  const document = placeDocument();
  document.reviews = Array.from({ length: 12 }, (_, index) => ({
    authorAttribution: { displayName: `Client ${index}` },
    rating: 5,
    text: { text: `Recenzie ${index}` },
  }));

  const data = mapPlaceDetails(document);
  assert.ok(data);
  assert.equal(data.reviews.length, GOOGLE_REVIEWS_MAX_ITEMS);
});

test("no profile link means no band at all", () => {
  const missing = placeDocument();
  delete missing.googleMapsUri;
  assert.equal(mapPlaceDetails(missing), null);

  const foreign = placeDocument();
  foreign.googleMapsUri = "https://example.test/place";
  assert.equal(mapPlaceDetails(foreign), null);
});

test("an answer with nothing usable is null rather than an empty band", () => {
  const empty = placeDocument();
  empty.reviews = [];
  assert.equal(mapPlaceDetails(empty), null);

  assert.equal(mapPlaceDetails(null), null);
  assert.equal(mapPlaceDetails("reviews"), null);
  assert.equal(mapPlaceDetails({ googleMapsUri: "https://maps.google.com/?cid=1" }), null);
});

test("an older string-shaped answer still maps", () => {
  const data = mapPlaceDetails({
    displayName: "FORMA",
    googleMapsUri: "https://maps.google.com/?cid=1",
    reviews: [{ authorAttribution: { displayName: "Ioana" }, rating: 4, text: "Foarte bine." }],
  });

  assert.ok(data);
  assert.equal(data.placeName, "FORMA");
  // No place-level rating: the band must not invent one.
  assert.equal(data.overallRating, null);
  assert.equal(data.totalCount, null);
  assert.equal(data.reviews[0].text, "Foarte bine.");
});

test("the cache life stays inside the Places ceiling", () => {
  assert.ok(GOOGLE_REVIEWS_CACHE_SECONDS > 0);
  assert.ok(GOOGLE_REVIEWS_CACHE_SECONDS <= GOOGLE_REVIEWS_MAX_AGE_SECONDS);
  assert.equal(GOOGLE_REVIEWS_MAX_AGE_SECONDS, 30 * 24 * 60 * 60);
});
