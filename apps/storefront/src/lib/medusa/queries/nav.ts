import "server-only";
import { CATEGORY_HANDLES } from "../../catalog/categories";
import { selectEligibleLeaves, type CategoryNode } from "../../catalog/leaf-categories";
import {
  buildNavTree,
  fallbackNavCategories,
  type NavCategory,
  type NavCategoryNode,
} from "../../catalog/nav";
import { getCategoryProductCounts, listCategories } from "./catalog";

/**
 * The navigation tree for the site header (PLAN.md §4.3, §9.5).
 *
 * Both reads are already cached and tagged (`medusa:catalog`), so the header
 * costs one cache lookup per render and is revalidated by the same signed
 * webhook as the catalogue. A Medusa outage must not take down every page in the
 * store layout, so failure falls back to the known ten disciplines with no
 * counts — real URLs, no invented numbers.
 */
export async function getNavCategories(): Promise<NavCategory[]> {
  try {
    const [categories, counts] = await Promise.all([
      listCategories(),
      getCategoryProductCounts(),
    ]);

    const countMap = new Map(Object.entries(counts));
    const tree = buildNavTree(
      categories as NavCategoryNode[],
      countMap,
      selectEligibleLeaves(categories as CategoryNode[], countMap),
    );

    return tree.length > 0 ? tree : fallbackNavCategories(CATEGORY_HANDLES);
  } catch {
    return fallbackNavCategories(CATEGORY_HANDLES);
  }
}
