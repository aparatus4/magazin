import "server-only";
import type { HttpTypes } from "@medusajs/types";
import { cacheLife, cacheTag } from "next/cache";
import { getMedusaClient } from "../sdk.server";
import {
  CATALOG_TAG,
  REGION_TAG,
  categoryTags,
  collectionTags,
  productTags,
} from "../cache-tags";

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
