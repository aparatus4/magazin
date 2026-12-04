import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import type { HttpTypes } from "@medusajs/types";
import {
  rankRelatedProducts,
  type RelatedCandidate,
} from "../../catalog/related";
import { CATALOG_TAG, productTags } from "../cache-tags";
import { mapStoreProduct, type CatalogProduct } from "../mappers/product";
import { getProductByHandle, getRomaniaRegion, listProducts } from "./catalog";

/** The band never shows more than four cards, and the page has one band. */
export const RELATED_PRODUCT_LIMIT = 4;

/** One read per source, bounded: the catalogue is tens of products, not thousands. */
const RELATED_SOURCE_LIMIT = 12;

export interface RelatedProductOptions {
  handle: string;
  limit?: number;
}

/**
 * Related products for a product page (§9.8 item 8).
 *
 * Three bounded catalogue reads — same top-level category, same collection,
 * newest — are unioned and ranked in `lib/catalog/related.ts`. Medusa has no
 * related-products endpoint, and the seed assigns most products to a single
 * discipline, so a category-only read would leave most bands empty; the newest
 * tail keeps the band honest rather than absent, and the component's title
 * never claims curation.
 *
 * The read is cached with the catalogue tag plus the product's own tag, so a
 * price or copy change invalidates the band through the same signed webhook.
 */
export async function listRelatedProducts({
  handle,
  limit = RELATED_PRODUCT_LIMIT,
}: RelatedProductOptions): Promise<CatalogProduct[]> {
  "use cache";
  cacheLife("hours");
  cacheTag(CATALOG_TAG, ...productTags(handle));

  const region = await getRomaniaRegion();
  if (!region) return [];

  const product = await getProductByHandle(handle, region.id);
  if (!product) return [];

  const subject = mapStoreProduct(product);
  if (!subject) return [];

  const categoryId = product.categories?.[0]?.id ?? null;
  const collectionId = product.collection?.id ?? null;

  const [byCategory, byCollection, newest] = await Promise.all([
    categoryId
      ? listProducts({
          regionId: region.id,
          categoryId,
          limit: RELATED_SOURCE_LIMIT,
        })
      : null,
    collectionId
      ? listProducts({
          regionId: region.id,
          collectionId,
          limit: RELATED_SOURCE_LIMIT,
        })
      : null,
    listProducts({ regionId: region.id, limit: RELATED_SOURCE_LIMIT }),
  ]);

  const productsById = new Map<string, CatalogProduct>();
  const candidates: RelatedCandidate[] = [];
  let index = 0;

  const consider = (storeProduct: HttpTypes.StoreProduct | undefined) => {
    if (!storeProduct) return;
    const position = index++;
    const mapped = mapStoreProduct(storeProduct);
    if (!mapped) return;

    productsById.set(mapped.id, mapped);
    candidates.push({
      id: mapped.id,
      handle: mapped.handle,
      title: mapped.title,
      categoryIds: (storeProduct.categories ?? [])
        .map((category) => category.id)
        .filter(Boolean),
      collectionId: storeProduct.collection?.id ?? null,
      materials: mapped.meta.materials,
      index: position,
    });
  };

  for (const response of [byCategory, byCollection, newest]) {
    for (const storeProduct of response?.products ?? []) consider(storeProduct);
  }

  return rankRelatedProducts(
    {
      id: subject.id,
      categoryIds: (product.categories ?? [])
        .map((category) => category.id)
        .filter(Boolean),
      collectionId,
      materials: subject.meta.materials,
    },
    candidates,
    limit,
  )
    .map((candidate) => productsById.get(candidate.id))
    .filter((mapped): mapped is CatalogProduct => Boolean(mapped));
}
