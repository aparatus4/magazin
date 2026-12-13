import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SEARCH_DOCUMENT_VERSION,
  SEARCH_INDEX,
  SEARCH_SETTINGS,
  buildCatalogueDocuments,
  categoryDocument,
  categoryDocumentId,
  productDocument,
  productDocumentId,
} from "../src/lib/search/documents.ts";

/** Only the fields `productDocument` reads; the rest of CatalogProduct is irrelevant here. */
function catalogProduct(overrides = {}) {
  return {
    id: "prod_1",
    handle: "halo-lamp",
    title: "Halo Lamp",
    subtitle: "A quiet halo",
    description: "Line one.\n\nLine two.",
    thumbnail: "https://assets.example/halo.png",
    imageAlt: null,
    categoryHandle: "home",
    categoryName: "Home & Living",
    availability: "ready",
    leadTimeLabel: null,
    leadTimeLabels: null,
    materials: ["PLA", "  ", "PLA Matte"],
    finishes: ["sand"],
    dimensions: { width_mm: 1, height_mm: 1, depth_mm: 1 },
    weightGrams: 400,
    care: null,
    edition: null,
    designerNote: null,
    priceMinor: 45500,
    priceVaries: false,
    isProvisional: true,
    meta: { availability: "ready" },
    variants: [],
    ...overrides,
  };
}

// --- index shape -----------------------------------------------------------

test("the index name and settings keep the public contract", () => {
  assert.equal(SEARCH_INDEX, "forma_catalog");
  assert.equal(SEARCH_SETTINGS.searchableAttributes[0], "title");
  assert.deepEqual(SEARCH_SETTINGS.filterableAttributes, ["type", "categoryHandle"]);
  // A displayed attribute is echoed in the API response, so long marketing copy
  // and any private field must stay out of it.
  for (const hidden of ["description", "materials", "finishes", "subtitle"]) {
    assert.equal(
      (SEARCH_SETTINGS.displayedAttributes ?? []).includes(hidden),
      false,
      `${hidden} must not be a displayed attribute`,
    );
  }
});

// --- product documents -----------------------------------------------------

test("a product document carries a prefixed id and the RON minor price", () => {
  const document = productDocument(catalogProduct());

  assert.equal(document.id, "product_prod_1");
  assert.equal(document.id, productDocumentId("prod_1"));
  // Meilisearch only accepts alphanumerics, hyphens and underscores in an id.
  assert.match(document.id, /^[A-Za-z0-9_-]+$/);
  assert.equal(document.documentVersion, SEARCH_DOCUMENT_VERSION);
  assert.equal(document.type, "product");
  assert.equal(document.handle, "halo-lamp");
  assert.equal(document.priceMinor, 45500);
  assert.equal(document.availability, "ready");
  assert.equal(document.categoryHandle, "home");
});

test("descriptions are collapsed, trimmed and clipped", () => {
  assert.equal(productDocument(catalogProduct()).description, "Line one. Line two.");

  const long = productDocument(catalogProduct({ description: "x".repeat(2000) }));
  assert.equal(long.description.length, 600);
});

test("empty or blank copy becomes null rather than an empty string", () => {
  const document = productDocument(
    catalogProduct({ subtitle: "   ", description: "\n\t", materials: [] }),
  );

  assert.equal(document.subtitle, null);
  assert.equal(document.description, null);
  assert.deepEqual(document.materials, []);
});

test("material and finish lists drop blanks and are bounded", () => {
  const document = productDocument(
    catalogProduct({
      materials: Array.from({ length: 30 }, (_, index) => `m${index}`),
    }),
  );

  assert.equal(document.materials.length, 12);
  assert.equal(productDocument(catalogProduct()).materials.includes(""), false);
});

test("an unpriced product keeps a null price", () => {
  assert.equal(productDocument(catalogProduct({ priceMinor: null })).priceMinor, null);
});

// --- category documents ----------------------------------------------------

test("a top-level category has no category handle of its own", () => {
  const document = categoryDocument({
    id: "pcat_home",
    name: "Home & Living",
    handle: "home",
    description: "Objects for the home.",
    parent_category_id: null,
  });

  assert.equal(document.id, categoryDocumentId("pcat_home"));
  assert.equal(document.categoryHandle, null);
  assert.equal(document.categoryName, null);
  assert.equal(document.availability, null);
  assert.equal(document.priceMinor, null);
});

test("a leaf category is filed under itself so a filter can find it", () => {
  const document = categoryDocument({
    id: "pcat_lighting",
    name: "Lighting",
    handle: "home-lighting",
    parent_category_id: "pcat_home",
  });

  assert.equal(document.categoryHandle, "home-lighting");
});

// --- the document set ------------------------------------------------------

test("the catalogue set is one flat, de-duplicated list", () => {
  const documents = buildCatalogueDocuments({
    products: [catalogProduct(), catalogProduct({ id: "prod_2", handle: "vase" })],
    categories: [
      { id: "pcat_home", name: "Home & Living", handle: "home", parent_category_id: null },
      { id: "pcat_lighting", name: "Lighting", handle: "home-lighting", parent_category_id: "pcat_home" },
    ],
  });

  assert.equal(documents.length, 4);
  assert.deepEqual(
    documents.map((document) => document.id),
    ["product_prod_1", "product_prod_2", "category_pcat_home", "category_pcat_lighting"],
  );
  assert.equal(new Set(documents.map((document) => document.id)).size, documents.length);
});

test("a repeated id collapses to one document, last write wins", () => {
  const documents = buildCatalogueDocuments({
    products: [catalogProduct(), catalogProduct({ title: "Second write" })],
    categories: [],
  });

  assert.equal(documents.length, 1);
  assert.equal(documents[0].title, "Second write");
});
