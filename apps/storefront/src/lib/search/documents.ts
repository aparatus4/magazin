import type { CatalogProduct } from "../medusa/mappers/product";

/**
 * Meilisearch document contract (PLAN.md §9.5, §7).
 *
 * Only public catalogue data is indexed: published products and their
 * categories. Carts, customers, orders, quotes, commissions and private uploads
 * never enter this shape — a document is written from a mapped
 * `CatalogProduct`, which already comes from the publishable Store API.
 *
 * Pure module: no Meilisearch client, no `server-only`, no environment reads, so
 * the document and settings rules are unit-tested directly
 * (`test/search-documents.test.mjs`).
 */

export const SEARCH_INDEX = "forma_catalog";

/**
 * Meilisearch keeps an index's schema across reindexes; bump this only if the
 * document *shape* changes, so a sync can tell schema staleness from content
 * staleness.
 */
export const SEARCH_DOCUMENT_VERSION = 1;

export const SEARCH_DOCUMENT_TYPES = ["product", "category"] as const;
export type SearchDocumentType = (typeof SEARCH_DOCUMENT_TYPES)[number];

export interface SearchDocument {
  /** Prefixed so a product and a category can never collide on id. */
  id: string;
  documentVersion: number;
  type: SearchDocumentType;
  handle: string;
  title: string;
  subtitle: string | null;
  description: string | null;
  categoryHandle: string | null;
  categoryName: string | null;
  materials: string[];
  finishes: string[];
  availability: string | null;
  priceMinor: number | null;
}

/**
 * Index settings are applied on every sync (Meilisearch makes them idempotent).
 *
 * `title` ranks first so a name match always beats a description match;
 * `type` and `categoryHandle` are filterable so the UI can constrain a search
 * without a second request, and nothing else is filterable because a filterable
 * attribute is indexed separately in memory.
 */
export const SEARCH_SETTINGS = {
  searchableAttributes: [
    "title",
    "subtitle",
    "categoryName",
    "materials",
    "finishes",
    "description",
  ],
  displayedAttributes: [
    "id",
    "type",
    "handle",
    "title",
    "categoryHandle",
    "categoryName",
    "availability",
    "priceMinor",
  ],
  filterableAttributes: ["type", "categoryHandle"],
  rankingRules: ["words", "typo", "proximity", "attribute", "sort", "exactness"],
} as const;

/** Descriptions are long marketing copy; the index only needs the opening. */
const DESCRIPTION_LIMIT = 600;
const LIST_LIMIT = 12;

/**
 * Meilisearch ids may only contain alphanumerics, hyphens and underscores, so
 * the type prefix uses an underscore — a colon makes the whole batch fail with
 * `invalid_document_id`.
 */
export const productDocumentId = (id: string) => `product_${id}`;
export const categoryDocumentId = (id: string) => `category_${id}`;

function clip(value: string | null | undefined, limit: number): string | null {
  if (!value) return null;
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.length > limit ? text.slice(0, limit).trimEnd() : text;
}

function boundedList(values: readonly string[]): string[] {
  return values
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
    .slice(0, LIST_LIMIT);
}

export function productDocument(product: CatalogProduct): SearchDocument {
  return {
    id: productDocumentId(product.id),
    documentVersion: SEARCH_DOCUMENT_VERSION,
    type: "product",
    handle: product.handle,
    title: product.title,
    subtitle: clip(product.subtitle, 200),
    description: clip(product.description, DESCRIPTION_LIMIT),
    categoryHandle: product.categoryHandle,
    categoryName: product.categoryName,
    materials: boundedList(product.materials),
    finishes: boundedList(product.finishes),
    availability: product.meta.availability,
    // RON minor units, the authoritative price. The indicative EUR copy is a
    // display concern and must never be indexed as a price (PLAN.md §0).
    priceMinor: product.priceMinor,
  };
}

export interface CategoryDocumentSource {
  id: string;
  name: string;
  handle: string;
  description?: string | null;
  parent_category_id?: string | null;
}

export function categoryDocument(category: CategoryDocumentSource): SearchDocument {
  return {
    id: categoryDocumentId(category.id),
    documentVersion: SEARCH_DOCUMENT_VERSION,
    type: "category",
    handle: category.handle,
    title: category.name,
    subtitle: null,
    description: clip(category.description, DESCRIPTION_LIMIT),
    categoryHandle: category.parent_category_id ? category.handle : null,
    categoryName: null,
    materials: [],
    finishes: [],
    availability: null,
    priceMinor: null,
  };
}

export interface CatalogueDocumentInput {
  products: readonly CatalogProduct[];
  categories: readonly CategoryDocumentSource[];
}

/**
 * One flat document set for the whole catalogue. Products are written first, so
 * if an id ever collided across types the product version is what a category
 * write would have to overwrite — categories only fill gaps.
 */
export function buildCatalogueDocuments({
  products,
  categories,
}: CatalogueDocumentInput): SearchDocument[] {
  const documents = new Map<string, SearchDocument>();

  for (const product of products) {
    const document = productDocument(product);
    documents.set(document.id, document);
  }

  for (const category of categories) {
    const document = categoryDocument(category);
    if (!documents.has(document.id)) documents.set(document.id, document);
  }

  return [...documents.values()];
}
