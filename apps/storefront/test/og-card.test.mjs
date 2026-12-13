import assert from "node:assert/strict";
import { test } from "node:test";
import { cardText, clampText, OG_IMAGE_SIZE } from "../src/lib/seo/og-text.ts";

/**
 * The rules behind the generated share cards (§9.8 item 9).
 *
 * The card renders message copy, and message copy carries `<em>` for the
 * serif-italic word — the one failure worth pinning is markup reaching the
 * image as literal `<em>` text, because no compiler sees inside a string.
 */

test("the card keeps the network-standard 1200x630 box", () => {
  assert.deepEqual(OG_IMAGE_SIZE, { width: 1200, height: 630 });
});

test("emphasis markup is stripped and whitespace collapsed", () => {
  assert.equal(
    cardText("A portrait you can <em>hold</em>."),
    "A portrait you can hold.",
  );
  assert.equal(
    cardText("Obiecte gândite să <em>rămână</em>."),
    "Obiecte gândite să rămână.",
  );
  assert.equal(cardText("  two\n  lines  "), "two lines");
  assert.equal(cardText("</em>stray<em>"), "stray");
});

test("a headline short enough is left exactly as written", () => {
  assert.equal(clampText("Halo Lamp", 120), "Halo Lamp");
});

test("a long headline is cut on a word boundary with an ellipsis", () => {
  const long =
    "The Portrait Studio sends three to five photographs through a digital sculpture and a hand finish";
  const cut = clampText(long, 60);
  const body = cut.slice(0, -1);

  assert.ok(cut.endsWith("…"));
  assert.ok(body.length <= 60);
  assert.ok(long.startsWith(body), "the card copy is a prefix of the source");
  // The cut falls between words: the next character in the source is a space.
  assert.equal(long.charAt(body.length), " ");
});

test("a single long word still yields something renderable", () => {
  const cut = clampText("x".repeat(200), 40);
  assert.ok(cut.endsWith("…"));
  assert.ok(cut.length <= 41);
});

test("trailing punctuation is dropped before the ellipsis", () => {
  const cut = clampText(`${"word ".repeat(30)}end.`, 24);
  assert.ok(cut.endsWith("…"));
  assert.ok(!/[,.;:—]…$/.test(cut));
});
