import assert from "node:assert/strict";
import { test } from "node:test";

import {
  QUOTE_PREVIEW_MAX_BYTES,
  QUOTE_PREVIEW_MAX_TRIANGLES,
  QUOTE_PREVIEW_TIMEOUT_MS,
  extensionOf,
  formatCount,
  formatExtent,
  parsePreviewMessage,
  previewDecision,
} from "../src/lib/quote/preview.ts";

/**
 * The rules of the browser preview (PLAN.md §9.7 item 2572).
 *
 * These are the decisions the component and its worker must agree on, and the
 * ones a customer can hit with an ordinary file: the 8 MiB boundary, a format
 * the page cannot draw, and a message that does not describe a triangle soup.
 */

test("the envelope matches the plan", () => {
  assert.equal(QUOTE_PREVIEW_MAX_BYTES, 8 * 1024 * 1024);
  assert.equal(QUOTE_PREVIEW_TIMEOUT_MS, 8_000);
  assert.equal(QUOTE_PREVIEW_MAX_TRIANGLES, 500_000);
});

test("only the three mesh formats are previewed, whatever the case", () => {
  for (const [name, extension] of [
    ["model.stl", "stl"],
    ["MODEL.STL", "stl"],
    ["part.obj", "obj"],
    ["scene.3mf", "3mf"],
  ]) {
    assert.deepEqual(previewDecision({ name, size: 1024 }), { kind: "preview", extension });
  }
});

test("the size boundary is inclusive, and a bigger file is not drawn", () => {
  assert.equal(previewDecision({ name: "a.stl", size: QUOTE_PREVIEW_MAX_BYTES }).kind, "preview");
  assert.deepEqual(previewDecision({ name: "a.stl", size: QUOTE_PREVIEW_MAX_BYTES + 1 }), {
    kind: "skip",
    reason: "too_large",
  });
});

test("a format the shop cannot print is not previewed either", () => {
  for (const name of ["model.step", "model.iges", "model.zip", "model", "model.stl.zip"]) {
    assert.deepEqual(previewDecision({ name, size: 1024 }), { kind: "skip", reason: "unsupported" }, name);
  }
});

test("an empty file is refused before a worker is created", () => {
  assert.deepEqual(previewDecision({ name: "a.stl", size: 0 }), { kind: "skip", reason: "empty" });
});

test("the extension is taken from the last dot only", () => {
  assert.equal(extensionOf("my.part.v2.STL"), "stl");
  assert.equal(extensionOf("no-extension"), null);
  assert.equal(extensionOf("  padded.obj  "), "obj");
});

const geometry = () => {
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 0, 1, 0,
    0, 0, 0, 0, 1, 0, 0, 0, 1,
  ]);
  return {
    type: "geometry",
    id: 1,
    positions,
    triangleCount: 2,
    bounds: { x: 1, y: 1, z: 1 },
  };
};

test("a valid worker message is accepted, and its count must match the buffer", () => {
  const message = parsePreviewMessage(geometry());
  assert.ok(message);
  assert.equal(message.type, "geometry");
  assert.equal(message.triangleCount, 2);
  assert.deepEqual(message.bounds, { x: 1, y: 1, z: 1 });

  assert.equal(parsePreviewMessage({ ...geometry(), triangleCount: 3 }), null);
  assert.equal(parsePreviewMessage({ ...geometry(), triangleCount: "2" }), null);
});

test("a buffer that is not a triangle soup is refused", () => {
  const base = geometry();
  assert.equal(parsePreviewMessage({ ...base, positions: [0, 1, 2] }), null);
  assert.equal(parsePreviewMessage({ ...base, positions: new Float32Array(8) }), null);
  assert.equal(parsePreviewMessage({ ...base, positions: new Float32Array(0) }), null);
  // 500,001 triangles would put ~54 MB of floats in the tab.
  const huge = new Float32Array((QUOTE_PREVIEW_MAX_TRIANGLES + 1) * 9);
  assert.equal(parsePreviewMessage({ ...base, positions: huge, triangleCount: QUOTE_PREVIEW_MAX_TRIANGLES + 1 }), null);
});

test("non-finite numbers and degenerate bounds are refused", () => {
  const base = geometry();
  const nan = new Float32Array(18);
  nan[0] = Number.NaN;
  assert.equal(parsePreviewMessage({ ...base, positions: nan }), null);

  const infiniteTail = new Float32Array(18);
  infiniteTail[17] = Number.POSITIVE_INFINITY;
  assert.equal(parsePreviewMessage({ ...base, positions: infiniteTail }), null);

  for (const bounds of [
    { x: 0, y: 0, z: 0 },
    { x: -1, y: 1, z: 1 },
    { x: Number.NaN, y: 1, z: 1 },
    { x: 1, y: 1 },
    "big",
    null,
  ]) {
    assert.equal(parsePreviewMessage({ ...base, bounds }), null, JSON.stringify(bounds));
  }
});

test("the error vocabulary is closed", () => {
  for (const code of ["parse_failed", "too_complex", "empty", "unsupported"]) {
    assert.deepEqual(parsePreviewMessage({ type: "error", id: 1, code }), { type: "error", id: 1, code });
  }
  assert.equal(parsePreviewMessage({ type: "error", id: 1, code: "stack_trace" }), null);
  assert.equal(parsePreviewMessage({ type: "error", id: 1 }), null);
  assert.equal(parsePreviewMessage({ type: "geometry", id: -1, positions: new Float32Array(9) }), null);
  assert.equal(parsePreviewMessage(null), null);
  assert.equal(parsePreviewMessage("geometry"), null);
});

test("the facts under the canvas read like a person wrote them", () => {
  assert.equal(formatCount(1234), "1,234");
  assert.equal(formatCount(1234567), "1,234,567");
  assert.equal(formatExtent({ x: 120, y: 80, z: 40 }), "120 × 80 × 40");
  assert.equal(formatExtent({ x: 120.25, y: 80.04, z: 0.5 }), "120.3 × 80 × 0.5");
});
