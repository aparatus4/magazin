import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MIN_LEAF_PRODUCTS,
  countProductsByCategoryId,
  hasDistinctLeafCopy,
  isEligibleLeafCategory,
  selectEligibleLeaves,
} from "../src/lib/catalog/leaf-categories.ts";

const topLevel = {
  id: "pcat_home",
  handle: "home",
  name: "Home & Living",
  description: "Objects for the home.",
  parent_category_id: null,
};

const leaf = {
  id: "pcat_vases",
  handle: "home-vases-vessels",
  name: "Vases & vessels",
  description: "Sculptural forms for stems and branches",
  parent_category_id: "pcat_home",
};

// --- product counts --------------------------------------------------------

test("a product counts toward every category it belongs to", () => {
  const counts = countProductsByCategoryId([
    { categories: [{ id: "pcat_home" }, { id: "pcat_vases" }] },
    { categories: [{ id: "pcat_home" }] },
    { categories: null },
  ]);

  assert.equal(counts.get("pcat_home"), 2);
  assert.equal(counts.get("pcat_vases"), 1);
  assert.equal(counts.get("pcat_missing"), undefined);
});

test("products without categories are ignored instead of throwing", () => {
  const counts = countProductsByCategoryId([{}, { categories: undefined }]);
  assert.equal(counts.size, 0);
});

// --- the publication rule --------------------------------------------------

test("the leaf threshold matches PLAN.md §9.5 (at least three real products)", () => {
  assert.equal(MIN_LEAF_PRODUCTS, 3);
  assert.equal(isEligibleLeafCategory(leaf, 2), false);
  assert.equal(isEligibleLeafCategory(leaf, 3), true);
});

test("a top-level category is never a leaf page", () => {
  assert.equal(isEligibleLeafCategory(topLevel, 20), false);
});

test("a leaf without its own copy is suppressed", () => {
  for (const description of ["", "   ", null, undefined, "Vases & vessels"]) {
    assert.equal(hasDistinctLeafCopy({ ...leaf, description }), false);
  }
  assert.equal(hasDistinctLeafCopy(leaf), true);
  assert.equal(isEligibleLeafCategory({ ...leaf, description: "" }, 5), false);
});

test("suppressed leaves are not selected for the sitemap", () => {
  const thinLeaf = {
    id: "pcat_lamps",
    handle: "home-lighting",
    name: "Lighting",
    description: "Lamps, pendants, and warm pools of light",
    parent_category_id: "pcat_home",
  };
  const orphanLeaf = {
    id: "pcat_orphan",
    handle: "orphan-leaf",
    name: "Orphan",
    description: "A leaf without its parent in the read",
    parent_category_id: "pcat_missing",
  };

  const counts = new Map([
    ["pcat_home", 4],
    ["pcat_vases", 3],
    ["pcat_lamps", 2],
    ["pcat_orphan", 9],
  ]);

  assert.deepEqual(
    selectEligibleLeaves([topLevel, leaf, thinLeaf, orphanLeaf], counts),
    [{ parentHandle: "home", handle: "home-vases-vessels" }],
  );
});

test("selected leaves are sorted and carry the parent handle for the route", () => {
  const jewellery = {
    id: "pcat_jewellery",
    handle: "jewellery",
    name: "Jewellery & Wear",
    description: "Small worn forms.",
    parent_category_id: null,
  };
  const rings = {
    id: "pcat_rings",
    handle: "jewellery-rings",
    name: "Rings",
    description: "Sculptural bands and signets",
    parent_category_id: "pcat_jewellery",
  };
  const pendants = {
    id: "pcat_pendants",
    handle: "jewellery-pendants",
    name: "Pendants",
    description: "Small gestures, close to the heart",
    parent_category_id: "pcat_jewellery",
  };

  const counts = new Map([
    ["pcat_vases", 3],
    ["pcat_rings", 3],
    ["pcat_pendants", 4],
  ]);

  assert.deepEqual(
    selectEligibleLeaves([rings, leaf, pendants, topLevel, jewellery], counts),
    [
      { parentHandle: "home", handle: "home-vases-vessels" },
      { parentHandle: "jewellery", handle: "jewellery-pendants" },
      { parentHandle: "jewellery", handle: "jewellery-rings" },
    ],
  );
});
