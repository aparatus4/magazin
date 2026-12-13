import assert from "node:assert/strict";
import { test } from "node:test";
import {
  RELATED_WEIGHTS,
  materialAnchor,
  rankRelatedProducts,
} from "../src/lib/catalog/related.ts";

const subject = {
  id: "prod_current",
  categoryIds: ["pcat_home"],
  collectionId: "col_picks",
  materials: ["Resin", "PLA"],
};

const candidate = (overrides = {}) => ({
  id: "prod_peer",
  handle: "peer",
  title: "Peer",
  categoryIds: ["pcat_home"],
  collectionId: null,
  materials: [],
  index: 0,
  ...overrides,
});

// --- ranking ---------------------------------------------------------------

test("the product being read is never its own recommendation", () => {
  const ranked = rankRelatedProducts(
    subject,
    [candidate({ id: subject.id, handle: "current" }), candidate()],
    4,
  );

  assert.deepEqual(
    ranked.map((entry) => entry.id),
    ["prod_peer"],
  );
});

test("a repeated candidate is counted once", () => {
  const ranked = rankRelatedProducts(
    subject,
    [
      candidate({ id: "prod_a", handle: "a", index: 0 }),
      candidate({ id: "prod_a", handle: "a", index: 3 }),
    ],
    4,
  );

  assert.deepEqual(
    ranked.map((entry) => entry.id),
    ["prod_a"],
  );
});

test("category outranks collection, which outranks material", () => {
  const sharedCategory = candidate({ id: "prod_cat", handle: "cat", index: 2 });
  const sharedCollection = candidate({
    id: "prod_col",
    handle: "col",
    categoryIds: ["pcat_other"],
    collectionId: "col_picks",
    index: 1,
  });
  const sharedMaterial = candidate({
    id: "prod_mat",
    handle: "mat",
    categoryIds: ["pcat_other"],
    materials: ["resin"],
    index: 0,
  });

  assert.ok(RELATED_WEIGHTS.category > RELATED_WEIGHTS.collection);
  assert.ok(RELATED_WEIGHTS.collection > RELATED_WEIGHTS.material);

  const ranked = rankRelatedProducts(
    subject,
    [sharedMaterial, sharedCollection, sharedCategory],
    4,
  );

  assert.deepEqual(
    ranked.map((entry) => entry.id),
    ["prod_cat", "prod_col", "prod_mat"],
  );
});

test("a second shared material breaks a tie between two peers", () => {
  const one = candidate({
    id: "prod_one",
    handle: "one",
    categoryIds: [],
    materials: ["resin"],
    index: 0,
  });
  const two = candidate({
    id: "prod_two",
    handle: "two",
    categoryIds: [],
    materials: ["PLA", "resin"],
    index: 1,
  });

  const ranked = rankRelatedProducts(subject, [one, two], 4);
  assert.deepEqual(
    ranked.map((entry) => entry.id),
    ["prod_two", "prod_one"],
  );
});

test("an exact tie resolves on source order, then handle, so two runs agree", () => {
  const first = candidate({
    id: "prod_b",
    handle: "b",
    categoryIds: [],
    index: 1,
  });
  const second = candidate({
    id: "prod_a",
    handle: "a",
    categoryIds: [],
    index: 1,
  });

  const ranked = rankRelatedProducts(subject, [first, second], 4);
  assert.deepEqual(
    ranked.map((entry) => entry.handle),
    ["a", "b"],
  );

  const reversed = rankRelatedProducts(subject, [second, first], 4);
  assert.deepEqual(
    reversed.map((entry) => entry.handle),
    ["a", "b"],
  );
});

test("a product that shares nothing is still reachable through the newest tail", () => {
  const ranked = rankRelatedProducts(
    subject,
    [
      candidate({
        id: "prod_none",
        handle: "none",
        categoryIds: [],
        materials: [],
      }),
    ],
    4,
  );

  assert.deepEqual(
    ranked.map((entry) => entry.id),
    ["prod_none"],
  );
});

test("the limit is respected, and a zero or negative limit returns nothing", () => {
  const candidates = Array.from({ length: 9 }, (_, position) =>
    candidate({
      id: `prod_${position}`,
      handle: `peer-${position}`,
      index: position,
    }),
  );

  assert.equal(rankRelatedProducts(subject, candidates, 4).length, 4);
  assert.deepEqual(rankRelatedProducts(subject, candidates, 0), []);
  assert.deepEqual(rankRelatedProducts(subject, candidates, -1), []);
  assert.deepEqual(rankRelatedProducts(subject, candidates, 1.5), []);
});

// --- material anchors ------------------------------------------------------

test("material names map onto the three sections the library actually has", () => {
  assert.equal(materialAnchor("resin"), "resin");
  assert.equal(materialAnchor("Rășină"), "resin");
  assert.equal(materialAnchor("PLA"), "filament");
  assert.equal(materialAnchor("PETG"), "filament");
  assert.equal(materialAnchor("Nylon"), "nylon");
  assert.equal(materialAnchor("  filament  "), "filament");
});

test("a material the library does not describe is not linked to a wrong section", () => {
  for (const label of ["", "   ", "recycled-ceramic", "ceramic", "wood"]) {
    assert.equal(materialAnchor(label), null, label);
  }
});
