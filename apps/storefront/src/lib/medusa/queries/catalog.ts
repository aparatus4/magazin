import "server-only";
import type { HttpTypes } from "@medusajs/types";
import { cacheLife, cacheTag } from "next/cache";
import { getMedusaClient } from "../sdk.server";
import {
  CATALOG_TAG,
  REGION_TAG,
  categoryTags,
  collectionTags,
  isSafeHandle,
  productTags,
} from "../cache-tags";
import {
  countProductsByCategoryId,
  selectEligibleLeaves,
  type CategoryMembership,
  type CategoryNode,
  type EligibleLeaf,
} from "../../catalog/leaf-categories";

/**
 * Catalogue reads are cached with `use cache` and tagged so only the
 * signature-verified `/api/revalidate` webhook can invalidate them. Every read
 * is a Server Component read: nothing here may be imported by a Client
 * Component.
 *
 * Lifetimes are a freshness ceiling, not the primary invalidation path — a
 * Medusa product/product-category change should call the webhook. The profile
 * only bounds how stale a catalogue can get if a webhook is missed.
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

const COLLECTION_FIELDS = "id,title,handle,metadata";

export async function getRomaniaRegion(): Promise<HttpTypes.StoreRegion | null> {
  "use cache";
  cacheLife("days");
  cacheTag(REGION_TAG);

  const sdk = getMedusaClient();
  const { regions } = await sdk.store.region.list();

  return (
    regions.find(
      (region) =>
        region.currency_code === "ron" &&
        region.countries?.some((country) => country.iso_2 === "ro"),
    ) ??
    regions.find((region) => region.currency_code === "ron") ??
    null
  );
}

export async function listTopLevelCategories(): Promise<HttpTypes.StoreProductCategory[]> {
  "use cache";
  cacheLife("hours");
  cacheTag(CATALOG_TAG);

  const sdk = getMedusaClient();
  const { product_categories } = await sdk.store.category.list({
    limit: 100,
    fields: CATEGORY_FIELDS,
  });

  return product_categories
    .filter((category) => !category.parent_category_id)
    .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
}

export async function getCategoryByHandle(
  handle: string,
): Promise<HttpTypes.StoreProductCategory | null> {
  if (!isSafeHandle(handle)) return null;
  return readCategoryByHandle(handle);
}

/**
 * The handle arrives from a URL segment, and an unsafe handle would throw while
 * building the cache tag — which surfaces as a 500. Validate outside the cached
 * function so a malformed URL is a not-found instead.
 */
async function readCategoryByHandle(
  handle: string,
): Promise<HttpTypes.StoreProductCategory | null> {
  "use cache";
  cacheLife("hours");
  cacheTag(...categoryTags(handle));

  const sdk = getMedusaClient();
  const { product_categories } = await sdk.store.category.list({
    handle,
    limit: 1,
    fields: CATEGORY_FIELDS,
  });

  return product_categories[0] ?? null;
}

/**
 * Resolve a leaf category together with its parent. Both segments come from the
 * URL, so the relationship is verified here: `/shop/art/home-lighting` must not
 * serve the same page as `/shop/home/home-lighting`.
 */
export async function getSubcategory(
  parentHandle: string,
  leafHandle: string,
): Promise<{
  parent: HttpTypes.StoreProductCategory;
  leaf: HttpTypes.StoreProductCategory;
} | null> {
  if (!isSafeHandle(parentHandle) || !isSafeHandle(leafHandle)) return null;
  if (parentHandle === leafHandle) return null;
  return readSubcategory(parentHandle, leafHandle);
}

async function readSubcategory(
  parentHandle: string,
  leafHandle: string,
): Promise<{
  parent: HttpTypes.StoreProductCategory;
  leaf: HttpTypes.StoreProductCategory;
} | null> {
  "use cache";
  cacheLife("hours");
  cacheTag(...categoryTags(parentHandle), ...categoryTags(leafHandle));

  const sdk = getMedusaClient();
  const { product_categories } = await sdk.store.category.list({
    handle: [parentHandle, leafHandle],
    limit: 2,
    fields: CATEGORY_FIELDS,
  });

  const parent = product_categories.find(
    (category) => category.handle === parentHandle && !category.parent_category_id,
  );
  const leaf = product_categories.find(
    (category) => category.handle === leafHandle && Boolean(category.parent_category_id),
  );

  if (!parent || !leaf || leaf.parent_category_id !== parent.id) return null;

  return { parent, leaf };
}

/**
 * All categories in one read, so the sitemap can select publishable leaves
 * without a request per leaf.
 */
export async function listCategories(): Promise<HttpTypes.StoreProductCategory[]> {
  "use cache";
  cacheLife("hours");
  cacheTag(CATALOG_TAG);

  const sdk = getMedusaClient();
  const { product_categories } = await sdk.store.category.list({
    limit: 500,
    fields: CATEGORY_FIELDS,
  });

  return product_categories;
}

/**
 * Products per category id, from one product read. Used by the leaf rule and
 * the sitemap; the catalogue is small (tens of products), so a single request
 * is cheaper than a count query per category.
 */
export async function getCategoryProductCounts(): Promise<Record<string, number>> {
  "use cache";
  cacheLife("hours");
  cacheTag(CATALOG_TAG);

  const sdk = getMedusaClient();
  const { products } = await sdk.store.product.list({
    limit: 500,
    fields: "id,*categories",
  });

  const counts = countProductsByCategoryId(products as CategoryMembership[]);

  return Object.fromEntries(counts);
}

/**
 * Leaves that may have a public page, i.e. the only subcategory URLs the
 * sitemap is allowed to publish.
 */
export async function listEligibleLeafCategories(): Promise<EligibleLeaf[]> {
  const [categories, counts] = await Promise.all([
    listCategories(),
    getCategoryProductCounts(),
  ]);

  return selectEligibleLeaves(
    categories as CategoryNode[],
    new Map(Object.entries(counts)),
  );
}

export async function listCollections(): Promise<HttpTypes.StoreCollection[]> {
  "use cache";
  cacheLife("hours");
  cacheTag(CATALOG_TAG);

  const sdk = getMedusaClient();
  const { collections } = await sdk.store.collection.list({
    limit: 100,
    fields: COLLECTION_FIELDS,
  });

  return collections;
}

export async function getCollectionByHandle(
  handle: string,
): Promise<HttpTypes.StoreCollection | null> {
  "use cache";
  cacheLife("hours");
  cacheTag(...collectionTags(handle));

  const sdk = getMedusaClient();
  const { collections } = await sdk.store.collection.list({
    handle,
    limit: 1,
    fields: COLLECTION_FIELDS,
  });

  return collections[0] ?? null;
}

export interface ProductListOptions {
  regionId: string;
  limit?: number;
  offset?: number;
  query?: string;
  categoryId?: string;
  collectionId?: string;
}

export async function listProducts({
  regionId,
  limit = 12,
  offset = 0,
  query,
  categoryId,
  collectionId,
}: ProductListOptions): Promise<HttpTypes.StoreProductListResponse> {
  "use cache";
  cacheLife("hours");
  cacheTag(CATALOG_TAG);

  const sdk = getMedusaClient();

  return sdk.store.product.list({
    region_id: regionId,
    limit,
    offset,
    fields: PRODUCT_FIELDS,
    ...(query ? { q: query } : {}),
    ...(categoryId ? { category_id: [categoryId] } : {}),
    ...(collectionId ? { collection_id: [collectionId] } : {}),
  });
}

export async function getProductByHandle(
  handle: string,
  regionId: string,
): Promise<HttpTypes.StoreProduct | null> {
  "use cache";
  cacheLife("hours");
  cacheTag(...productTags(handle));

  const sdk = getMedusaClient();
  const { products } = await sdk.store.product.list({
    handle,
    region_id: regionId,
    limit: 1,
    fields: PRODUCT_FIELDS,
  });

  return products[0] ?? null;
}
