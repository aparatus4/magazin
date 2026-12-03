import assert from "node:assert/strict";
import { test } from "node:test";
import { selectEligibleLeaves } from "../src/lib/catalog/leaf-categories.ts";
import { buildNavTree, fallbackNavCategories } from "../src/lib/catalog/nav.ts";

const categories = [
  {
    id: "pcat_home",
    handle: "home",
    name: "Home & Living",
    parent_category_id: null,
    rank: 1,
  },
  {
    id: "pcat_art",
    handle: "art",
    name: "Art",
    parent_category_id: null,
    rank: 2,
  },
  {
    id: "pcat_vases",
    handle: "home-vases",
    name: "Vases & vessels",
    description: "Sculptural forms for stems and branches.",
    parent_category_id: "pcat_home",
    rank: 1,
  },
  {
    id: "pcat_thin",
    handle: "home-thin",
    name: "Thin leaf",
    description: "Only one product, so no page.",
    parent_category_id: "pcat_home",
    rank: 0,
  },
  {
    id: "pcat_art_prints",
    handle: "art-prints",
    name: "Prints",
    description: "Limited edition prints.",
    parent_category_id: "pcat_art",
    rank: 3,
  },
];

const counts = new Map([
  ["pcat_home", 4],
  ["pcat_art", 3],
  ["pcat_vases", 4],
  ["pcat_thin", 1],
  ["pcat_art_prints", 3],
]);

const leaves = selectEligibleLeaves(categories, counts);

test("the menu lists top-level disciplines in rank order", () => {
  const nav = buildNavTree(categories, counts, leaves);
  assert.deepEqual(
    nav.map((category) => category.handle),
    ["home", "art"],
  );
});

test("product counts come from the catalogue, not from copy", () => {
  const nav = buildNavTree(categories, counts, leaves);
  assert.equal(nav[0].count, 4);
  assert.equal(nav[1].count, 3);
});

test("only leaves that pass the public leaf rule appear as children", () => {
  const nav = buildNavTree(categories, counts, leaves);
  assert.deepEqual(
    nav[0].children.map((child) => child.handle),
    ["home-vases"],
  );
  assert.deepEqual(
    nav[1].children.map((child) => child.handle),
    ["art-prints"],
  );
});

test("child links point at the two-segment leaf route", () => {
  const nav = buildNavTree(categories, counts, leaves);
  assert.equal(nav[0].children[0].href, "/shop/home/home-vases");
});

test("children stay ordered by rank even when returned unsorted", () => {
  const promoted = new Map([...counts, ["pcat_thin", 5]]);
  const nav = buildNavTree(
    [...categories].reverse(),
    promoted,
    selectEligibleLeaves(categories, promoted),
  );
  assert.deepEqual(
    nav[0].children.map((child) => child.handle),
    ["home-thin", "home-vases"],
  );
});

test("a suppressed leaf list produces no child links", () => {
  const nav = buildNavTree(categories, counts, []);
  assert.equal(nav[0].children.length, 0);
  assert.equal(nav[1].children.length, 0);
});

test("a category without a name falls back to its handle", () => {
  const nav = buildNavTree(
    [{ id: "pcat_x", handle: "tech", name: null, parent_category_id: null }],
    new Map(),
    [],
  );
  assert.equal(nav[0].name, "tech");
  assert.equal(nav[0].count, 0);
});

test("the degraded menu still carries real category URLs", () => {
  const nav = fallbackNavCategories(["home", "art"]);
  assert.deepEqual(
    nav.map((category) => ({ handle: category.handle, count: category.count })),
    [
      { handle: "home", count: 0 },
      { handle: "art", count: 0 },
    ],
  );
});
