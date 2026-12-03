import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { reportPageView } from "@/lib/analytics/page-view";
import { ProductCard } from "@/components/product/product-card";
import { ShopFilters } from "@/components/shop/shop-filters";
import { ShopPagination } from "@/components/shop/shop-pagination";
import {
  ShopSearchForm,
  ShopSearchFormShell,
} from "@/components/shop/shop-search-form";
import { ShopSortForm } from "@/components/shop/shop-sort";
import { Link } from "@/i18n/navigation";
import {
  parseShopQuery,
  shopPageCount,
  SHOP_PAGE_SIZE,
  type ShopSearchParams,
} from "@/lib/catalog/shop-query";
import type { CatalogProduct } from "@/lib/medusa/mappers/product";
import { mapStoreProducts } from "@/lib/medusa/mappers/product";
import {
  getCatalogProductCount,
  getRomaniaRegion,
  listShopProducts,
  listTopLevelCategories,
  SHOP_ENUMERABLE_LIMIT,
} from "@/lib/medusa/queries/catalog";

/**
 * The catalogue browser. All state lives in the URL (PLAN.md §4.6), so this
 * component is a pure function of `searchParams`: search term, discipline,
 * availability, sort and page all come from the query string and every control
 * renders a real link.
 */
export async function ShopResults({
  locale,
  searchParams,
}: {
  locale: string;
  searchParams: Promise<ShopSearchParams>;
}) {
  const t = await getTranslations("Shop");

  await connection();

  const query = parseShopQuery(await searchParams);

  let categories: Array<{ handle: string; name: string }> = [];
  let products: CatalogProduct[] = [];
  let catalogSize = 0;
  let total = 0;
  let pageCount = 1;
  let degraded = false;
  let failed = false;

  try {
    const [region, topLevel, size] = await Promise.all([
      getRomaniaRegion(),
      listTopLevelCategories(),
      getCatalogProductCount(),
    ]);
    if (!region) throw new Error("Romania region was not found.");

    catalogSize = size;
    categories = topLevel.map((category) => ({
      handle: category.handle,
      name: category.name,
    }));

    const category = query.category
      ? topLevel.find((entry) => entry.handle === query.category)
      : undefined;

    // An unknown handle is an empty filter, not a silent fallback to the full
    // catalogue: showing everything would misrepresent the URL.
    if (!query.category || category) {
      const result = await listShopProducts({
        regionId: region.id,
        q: query.q || undefined,
        categoryId: category?.id,
        availability: query.availability ?? undefined,
        sort: query.sort,
        offset: (query.page - 1) * SHOP_PAGE_SIZE,
        limit: SHOP_PAGE_SIZE,
      });

      products = mapStoreProducts(result.products);
      total = result.total;
      degraded = result.degraded;
      pageCount = shopPageCount(result.total);
    }
  } catch (cause) {
    unstable_rethrow(cause);
    console.error("[storefront] Failed to load the shop.", cause);
    failed = true;
  }

  if (failed) {
    return (
      <div className="empty-band">
        <p>{t("error")}</p>
      </div>
    );
  }

  const hasFilters = Boolean(query.q || query.category || query.availability);
  const isPagedBeyondEnd = query.page > 1 && total > 0 && !products.length;
  const countLine =
    hasFilters && catalogSize > total
      ? t("resultsOf", { count: total, total: catalogSize })
      : t("results", { count: total });
  const emptyMessage = isPagedBeyondEnd
    ? t("emptyPage")
    : query.q && !query.category && !query.availability
      ? t("empty")
      : hasFilters
        ? t("emptyFiltered")
        : t("empty");

  // The list step (§9.5): the filter is a URL, so only its size is sent.
  if (products.length > 0) {
    await reportPageView({
      name: "view_item_list",
      data: { list_type: "shop", item_count: products.length },
    });
  }

  return (
    <>
      <div className="shop-toolbar">
        <Suspense fallback={<ShopSearchFormShell locale={locale} />}>
          <ShopSearchForm locale={locale} />
        </Suspense>
        <Suspense fallback={null}>
          <ShopSortForm locale={locale} />
        </Suspense>
      </div>

      <ShopFilters
        query={query}
        categories={categories}
        showAvailability={catalogSize > 0 && catalogSize <= SHOP_ENUMERABLE_LIMIT}
      />

      <div className="shop-results-row">
        <p className="shop-results">{countLine}</p>
        {hasFilters ? (
          <Link className="link-arrow" href="/shop">
            {t("clearFilters")}
          </Link>
        ) : null}
      </div>

      {degraded ? <p className="shop-note">{t("degraded")}</p> : null}

      {products.length ? (
        <div className="shop-grid">
          {products.map((product) => (
            <ProductCard key={product.id} product={product} locale={locale} headingLevel={2} />
          ))}
        </div>
      ) : (
        <div className="empty-band">
          <p>{emptyMessage}</p>
          <Link className="link-arrow" href="/shop">
            {isPagedBeyondEnd ? t("firstPage") : t("clearFilters")}
          </Link>
        </div>
      )}

      <ShopPagination query={query} pageCount={pageCount} />
    </>
  );
}
