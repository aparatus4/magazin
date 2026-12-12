/**
 * The hero's proof row (§9.2, §9.10 VF-5, D-85).
 *
 * The row is a switch, not a copy: it may state a rating only when the Store API
 * has published reviews behind it. These cases pin both halves — the empty path
 * answers nothing (so the hero keeps its delivery-and-VAT line and renders no
 * stars), and a real aggregate becomes one sentence with the API's own count.
 *
 * The fixtures are built by the contract's own `summariseRatings`, so the
 * "turns on" case runs the same arithmetic the API runs rather than a
 * hand-written summary that could disagree with it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { emptyRatingSummary, summariseRatings } from "@forma/contracts/review";

import { filledStars, heroRating, STAR_COUNT } from "../src/lib/reviews/hero-rating.ts";

// --- the empty path ---------------------------------------------------------

test("no published reviews answers null, so the row keeps its copy", () => {
  assert.equal(heroRating(emptyRatingSummary(), "ro"), null);
  assert.equal(heroRating(emptyRatingSummary(), "en"), null);
});

test("a zero count answers null even if the average somehow survived", () => {
  // The failure this guards: "5,0 din 0 recenzii" is an invented review with a
  // real number on it. The route's own contract is average null at count 0, so
  // this is the defensive half of the same rule.
  assert.equal(heroRating({ ...emptyRatingSummary(), average: 5 }, "ro"), null);
});

test("an average with no count is not a rating the hero may state", () => {
  const summary = { ...emptyRatingSummary(), average: 4.4 };
  assert.equal(heroRating(summary, "en"), null);
});

test("a count whose average is null stays silent rather than showing zero stars", () => {
  const summary = { ...emptyRatingSummary(), count: 7 };
  assert.equal(heroRating(summary, "ro"), null);
});

test("a negative or non-finite average is refused", () => {
  const base = { ...emptyRatingSummary(), count: 3 };
  assert.equal(heroRating({ ...base, average: 0 }, "en"), null);
  assert.equal(heroRating({ ...base, average: -1 }, "en"), null);
  assert.equal(heroRating({ ...base, average: Number.NaN }, "en"), null);
});

// --- the live path ----------------------------------------------------------

test("published reviews produce the sentence's two values, and the count is the API's", () => {
  const summary = summariseRatings([5, 5, 4, 5, 5]);
  const rating = heroRating(summary, "en");

  assert.ok(rating, "a published aggregate must render the row");
  assert.equal(rating.count, summary.count);
  assert.equal(rating.count, 5);
  assert.equal(rating.average, summary.average?.toFixed(1));
  assert.equal(rating.average, "4.8");
});

test("the average carries the locale's decimal separator", () => {
  const summary = summariseRatings([5, 4, 5]);
  assert.equal(summary.average, 4.7);
  assert.equal(heroRating(summary, "ro")?.average, "4,7");
  assert.equal(heroRating(summary, "en")?.average, "4.7");
});

test("one review still states the truth, in the singular", () => {
  const rating = heroRating(summariseRatings([4]), "en");
  assert.equal(rating?.count, 1);
  assert.equal(rating?.average, "4.0");
});

test("a whole-number average keeps one decimal rather than rounding to an integer", () => {
  assert.equal(heroRating(summariseRatings([5, 5, 5]), "en")?.average, "5.0");
  assert.equal(heroRating(summariseRatings([5, 5, 5]), "ro")?.average, "5,0");
});

// --- the star row follows the average, not the concept ---------------------

test("the filled stars follow the rounded average", () => {
  assert.equal(filledStars(4.9), 5);
  assert.equal(filledStars(4.5), 5);
  assert.equal(filledStars(4.4), 4);
  assert.equal(filledStars(3.4), 3);
  assert.equal(filledStars(1), 1);
});

test("the star row is clamped to the five stars the markup renders", () => {
  assert.equal(STAR_COUNT, 5);
  assert.equal(filledStars(0), 0);
  assert.equal(filledStars(-2), 0);
  assert.equal(filledStars(9), STAR_COUNT);
  assert.equal(filledStars(Number.NaN), 0);
});

test("the rating's filled count is the same rule as filledStars", () => {
  const rating = heroRating(summariseRatings([4, 4, 3, 5, 2]), "en");
  assert.equal(rating?.average, "3.6");
  assert.equal(rating?.filled, filledStars(3.6));
  assert.equal(rating?.filled, 4);
});
