/**
 * Site navigation model (PLAN.md §9.5, §4.3).
 *
 * The ten top-level disciplines come from Medusa, and a subcategory only appears
 * in the menu when it has its own reachable page — the same rule the sitemap and
 * the leaf route use (`leaf-categories.ts`). Linking a suppressed leaf would put
 * a 404 in the navigation, so the menu is built from the same authority rather
 * than from a second copy of the taxonomy.
 *
 * Pure module: no imports beyond its own types. The server computes the
 * eligible leaves (`selectEligibleLeaves`) and passes Medusa records in, so this
 * can be unit tested and the DTO can cross into the Client Component header
 * safely.
 */

export interface NavSubcategory {
  handle: string;
  name: string;
  href: string;
}

export interface NavCategory {
  handle: string;
  /** Medusa name, used only when the handle has no translated label. */
  name: string;
  /** Live product count for this discipline. */
  count: number;
  /** Subcategories with their own reachable page. */
  children: NavSubcategory[];
  /**
   * Every subcategory Medusa holds, reachable or not. Display-only: the concept
   * showed the full taxonomy in the mega menu and on the category cards, and a
   * suppressed leaf is still a real name. Never render these as links.
   */
  displayChildren: NavSubcategory[];
}

export interface NavCategoryNode {
  id: string;
  handle: string;
  name?: string | null;
  description?: string | null;
  parent_category_id?: string | null;
  rank?: number | null;
}

/** A leaf that already passed the public leaf rule. */
export interface NavLeaf {
  parentHandle: string;
  handle: string;
}

function byRankThenName(a: NavCategoryNode, b: NavCategoryNode): number {
  const rank = (a.rank ?? 0) - (b.rank ?? 0);
  if (rank !== 0) return rank;
  return (a.name ?? a.handle).localeCompare(b.name ?? b.handle);
}

function displayName(category: NavCategoryNode): string {
  const name = category.name?.trim();
  return name && name.length > 0 ? name : category.handle;
}

/**
 * Build the menu tree from one category read and one product-count read.
 *
 * - top level: every category without a parent, ordered by Medusa `rank`
 * - children: only categories that also pass the public leaf rule
 * - counts: the live product count, never a marketing number
 */
export function buildNavTree(
  categories: NavCategoryNode[],
  counts: Map<string, number>,
  leaves: NavLeaf[],
): NavCategory[] {
  const eligible = new Set(leaves.map((leaf) => `${leaf.parentHandle}/${leaf.handle}`));

  const childrenByParent = new Map<string, NavCategoryNode[]>();
  for (const category of categories) {
    const parentId = category.parent_category_id;
    if (!parentId) continue;
    const list = childrenByParent.get(parentId) ?? [];
    list.push(category);
    childrenByParent.set(parentId, list);
  }

  return categories
    .filter((category) => !category.parent_category_id)
    .sort(byRankThenName)
    .map((category) => ({
      handle: category.handle,
      name: displayName(category),
      count: counts.get(category.id) ?? 0,
      children: (childrenByParent.get(category.id) ?? [])
        .filter((child) => eligible.has(`${category.handle}/${child.handle}`))
        .sort(byRankThenName)
        .map((child) => ({
          handle: child.handle,
          name: displayName(child),
          href: `/shop/${category.handle}/${child.handle}`,
        })),
      displayChildren: (childrenByParent.get(category.id) ?? [])
        .sort(byRankThenName)
        .map((child) => ({
          handle: child.handle,
          name: displayName(child),
          href: `/shop/${category.handle}/${child.handle}`,
        })),
    }));
}

/**
 * Degraded menu: the known disciplines with no counts or children. Used when
 * Medusa is unreachable, so the storefront header still renders real category
 * URLs (and translations) instead of failing the whole layout.
 */
export function fallbackNavCategories(
  handles: readonly string[],
): NavCategory[] {
  return handles.map((handle) => ({
    handle,
    name: handle,
    count: 0,
    children: [],
    displayChildren: [],
  }));
}
