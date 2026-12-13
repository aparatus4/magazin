/**
 * Leaf-category publication rules.
 *
 * The seed creates ten top-level disciplines with six subcategories each, but a
 * leaf page only earns its own URL when it has real assortment and its own copy.
 * This module is pure (no `server-only`, no Medusa client) so the rule can be
 * unit tested and reused by the route, the sitemap, and the revalidation body.
 *
 * PLAN.md §9.5: "Category/subcategory pages resolve Medusa handles and unique
 * copy; suppress a leaf page unless it has at least three real products and
 * distinct content."
 */

/** A leaf needs this many live products before it becomes a reachable page. */
export const MIN_LEAF_PRODUCTS = 3;

/** The subset of a Medusa category the rule depends on. */
export interface CategoryNode {
  id: string;
  handle: string;
  name?: string | null;
  description?: string | null;
  parent_category_id?: string | null;
}

/** The subset of a Medusa product the rule depends on. */
export interface CategoryMembership {
  categories?: { id: string }[] | null;
}

export interface EligibleLeaf {
  parentHandle: string;
  handle: string;
}

/**
 * Count products per category id. A product can belong to its discipline and to
 * one leaf, so both ids are counted; the caller decides which one it needs.
 */
export function countProductsByCategoryId(
  products: CategoryMembership[],
): Map<string, number> {
  const counts = new Map<string, number>();

  for (const product of products) {
    for (const category of product.categories ?? []) {
      counts.set(category.id, (counts.get(category.id) ?? 0) + 1);
    }
  }

  return counts;
}

/**
 * "Distinct content" means the leaf carries its own copy. An empty description
 * (or one that only repeats the name) is not enough to justify a separate page
 * next to its parent discipline.
 */
export function hasDistinctLeafCopy(leaf: CategoryNode): boolean {
  const description = leaf.description?.trim() ?? "";
  if (!description) return false;

  const name = leaf.name?.trim().toLowerCase() ?? "";
  return description.toLowerCase() !== name;
}

/** A page exists only for a child category with assortment and its own copy. */
export function isEligibleLeafCategory(
  leaf: CategoryNode,
  productCount: number,
): boolean {
  return Boolean(leaf.parent_category_id) && productCount >= MIN_LEAF_PRODUCTS && hasDistinctLeafCopy(leaf);
}

/**
 * Every leaf that should have a public URL, with the parent handle that forms
 * the route. Used to build the sitemap so suppressed leaves are never
 * advertised to crawlers.
 */
export function selectEligibleLeaves(
  categories: CategoryNode[],
  counts: Map<string, number>,
): EligibleLeaf[] {
  const byId = new Map(categories.map((category) => [category.id, category]));
  const leaves: EligibleLeaf[] = [];

  for (const category of categories) {
    const parentId = category.parent_category_id;
    if (!parentId) continue;
    if (!isEligibleLeafCategory(category, counts.get(category.id) ?? 0)) continue;

    const parent = byId.get(parentId);
    if (!parent) continue;

    leaves.push({ parentHandle: parent.handle, handle: category.handle });
  }

  return leaves.sort(
    (a, b) =>
      a.parentHandle.localeCompare(b.parentHandle) || a.handle.localeCompare(b.handle),
  );
}
