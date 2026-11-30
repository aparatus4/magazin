import "server-only";
import type { HttpTypes } from "@medusajs/types";
import { cache } from "react";
import { getMedusaClient } from "../sdk.server";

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

export const getRomaniaRegion = cache(
  async (): Promise<HttpTypes.StoreRegion | null> => {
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
  },
);

export const listTopLevelCategories = cache(
  async (): Promise<HttpTypes.StoreProductCategory[]> => {
    const sdk = getMedusaClient();
    const { product_categories } = await sdk.store.category.list({
      limit: 100,
      fields: CATEGORY_FIELDS,
    });

    return product_categories
      .filter((category) => !category.parent_category_id)
      .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
  },
);

export const getCategoryByHandle = cache(
  async (handle: string): Promise<HttpTypes.StoreProductCategory | null> => {
    const sdk = getMedusaClient();
    const { product_categories } = await sdk.store.category.list({
      handle,
      limit: 1,
      fields: CATEGORY_FIELDS,
    });

    return product_categories[0] ?? null;
  },
);

export interface ProductListOptions {
  regionId: string;
  limit?: number;
  offset?: number;
  query?: string;
  categoryId?: string;
}

export const listProducts = cache(
  async ({
    regionId,
    limit = 12,
    offset = 0,
    query,
    categoryId,
  }: ProductListOptions): Promise<HttpTypes.StoreProductListResponse> => {
    const sdk = getMedusaClient();

    return sdk.store.product.list({
      region_id: regionId,
      limit,
      offset,
      fields: PRODUCT_FIELDS,
      ...(query ? { q: query } : {}),
      ...(categoryId ? { category_id: [categoryId] } : {}),
    });
  },
);

export const getProductByHandle = cache(
  async (
    handle: string,
    regionId: string,
  ): Promise<HttpTypes.StoreProduct | null> => {
    const sdk = getMedusaClient();
    const { products } = await sdk.store.product.list({
      handle,
      region_id: regionId,
      limit: 1,
      fields: PRODUCT_FIELDS,
    });

    return products[0] ?? null;
  },
);
