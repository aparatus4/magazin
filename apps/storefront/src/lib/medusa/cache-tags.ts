/**
 * Cache tags for Medusa-backed catalogue data.
 *
 * Pure string logic (no `next/cache` import) so the tag vocabulary can be unit
 * tested and reused by the invalidation route. A tag must stay well under
 * Next's 256-character limit and be stable across deploys: the same handle must
 * produce the same tag forever, otherwise a webhook invalidates nothing.
 */

export const CATALOG_TAG = "medusa:catalog";
export const REGION_TAG = "medusa:region";

/**
 * The public portrait gallery (D-39.11). It is not catalogue data, but it is a
 * public, cacheable read invalidated the same way: a withdrawal clears it, and
 * the 60 s profile only bounds how stale the page can be if that call is missed.
 */
export const GALLERY_TAG = "commissions:gallery";

const HANDLE_PATTERN = /^[a-z0-9][a-z0-9-]{0,127}$/;

/**
 * Handles come from Medusa, but they are interpolated into a cache tag and a
 * revalidation request body. Anything that is not a plain slug is rejected
 * rather than silently producing a tag that can never be revalidated.
 */
export function isSafeHandle(handle: string): boolean {
  return HANDLE_PATTERN.test(handle);
}

const requireHandle = (kind: string, handle: string): string => {
  if (!isSafeHandle(handle)) {
    throw new Error(`Invalid ${kind} handle for a cache tag: expected a lowercase slug`);
  }
  return handle;
};

export const productTag = (handle: string) =>
  `medusa:product:${requireHandle("product", handle)}`;

export const categoryTag = (handle: string) =>
  `medusa:category:${requireHandle("category", handle)}`;

export const collectionTag = (handle: string) =>
  `medusa:collection:${requireHandle("collection", handle)}`;

/**
 * Tags for a product read: the product itself plus the list-level tag so a
 * catalogue-wide change (new product, price re-seed) also clears it.
 */
export const productTags = (handle: string): string[] => [CATALOG_TAG, productTag(handle)];

export const categoryTags = (handle: string): string[] => [
  CATALOG_TAG,
  categoryTag(handle),
];

export const collectionTags = (handle: string): string[] => [
  CATALOG_TAG,
  collectionTag(handle),
];

/** Deduplicated, order-stable tag list for a revalidation request. */
export function collectTags(input: {
  productHandles?: string[];
  categoryHandles?: string[];
  collectionHandles?: string[];
  catalog?: boolean;
  region?: boolean;
}): string[] {
  const tags: string[] = [];

  if (input.catalog) tags.push(CATALOG_TAG);
  if (input.region) tags.push(REGION_TAG);

  for (const handle of input.productHandles ?? []) tags.push(productTag(handle));
  for (const handle of input.categoryHandles ?? []) tags.push(categoryTag(handle));
  for (const handle of input.collectionHandles ?? []) tags.push(collectionTag(handle));

  return [...new Set(tags)];
}
