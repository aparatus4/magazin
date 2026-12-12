import "server-only";
import type { HttpTypes } from "@medusajs/types";
import { getMedusaClient } from "@/lib/medusa/sdk.server";
import { mapStoreProducts } from "@/lib/medusa/mappers/product";
import { getSearchConfig } from "@/lib/env";
import { buildCatalogueDocuments, type SearchDocument } from "./documents";
import {
  describeSearchConfig,
  replaceCatalogueDocuments,
  type ReplaceResult,
} from "./meilisearch.server";

/**
 * Catalogue → Meilisearch sync (PLAN.md §9.5).
 *
 * This is the only writer of the search index. It reads *published* products
 * and categories through the publishable Store API — the same visibility rule
 * the storefront pages use — so a draft or a product hidden from the storefront
 * sales channel never becomes searchable. Prices are the region's RON amounts;
 * no customer, cart, order, quote or commission data is read at all.
 *
 * Runs from the signed `POST /api/search/sync` route, which the deployment (or
 * an operator) calls after a catalogue change, exactly like `/api/revalidate`.
 */

const PRODUCT_FIELDS = [
  "id",
  "handle",
  "title",
  "subtitle",
  "description",
  "thumbnail",
  "metadata",
  "*images",
  "*categories",
  "*variants.calculated_price",
  "*variants.options",
].join(",");

const CATEGORY_FIELDS = "id,name,handle,description,parent_category_id,rank";

const CATALOGUE_LIMIT = 500;

export interface SyncReport {
  documents: number;
  products: number;
  categories: number;
  removed: number;
  tasks: number[];
  target: string;
  durationMs: number;
}

export class SearchNotConfiguredError extends Error {
  constructor() {
    super("MEILISEARCH_HOST and MEILISEARCH_API_KEY must be set to sync the search index.");
    this.name = "SearchNotConfiguredError";
  }
}

/**
 * Read the publishable catalogue and replace the documents in one pass.
 *
 * Sequential rather than streaming: the catalogue is bounded (hundreds of
 * products), and a full replace makes the job idempotent — a retry after a
 * partial failure converges on the same index state.
 */
export async function syncCatalogueToSearch(): Promise<SyncReport> {
  const config = getSearchConfig();
  if (!config) throw new SearchNotConfiguredError();

  const startedAt = Date.now();
  const sdk = getMedusaClient();

  const { regions } = await sdk.store.region.list();
  const region =
    regions.find(
      (candidate) =>
        candidate.currency_code === "ron" &&
        candidate.countries?.some((country) => country.iso_2 === "ro"),
    ) ??
    regions.find((candidate) => candidate.currency_code === "ron") ??
    null;

  if (!region) {
    throw new Error("The RON region was not found; refusing to sync prices without it.");
  }

  const [productResponse, categoryResponse] = await Promise.all([
    sdk.store.product.list({
      region_id: region.id,
      limit: CATALOGUE_LIMIT,
      fields: PRODUCT_FIELDS,
      order: "title",
    }),
    sdk.store.category.list({ limit: CATALOGUE_LIMIT, fields: CATEGORY_FIELDS }),
  ]);

  const products = productResponse.products ?? [];
  const total = productResponse.count ?? products.length;

  if (total > products.length) {
    // Truncating silently would leave the tail of the catalogue unsearchable,
    // so report it as a failure the operator has to resolve.
    throw new Error(
      `The catalogue has ${total} products but only ${products.length} were read; raise CATALOGUE_LIMIT before syncing.`,
    );
  }

  const mapped = mapStoreProducts(products);
  const categories = (categoryResponse.product_categories ?? []) as HttpTypes.StoreProductCategory[];

  const documents: SearchDocument[] = buildCatalogueDocuments({
    products: mapped,
    categories,
  });

  const replaced: ReplaceResult = await replaceCatalogueDocuments(config, documents);

  console.info(
    `[search] Synced ${replaced.indexed} documents (${mapped.length} products, ${categories.length} categories, ${replaced.removed} removed) to ${describeSearchConfig(config)}.`,
  );

  return {
    documents: replaced.indexed,
    products: mapped.length,
    categories: categories.length,
    removed: replaced.removed,
    tasks: replaced.tasks,
    target: describeSearchConfig(config),
    durationMs: Date.now() - startedAt,
  };
}
