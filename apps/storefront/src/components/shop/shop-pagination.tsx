import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import {
  shopHref,
  shopPageWindow,
  type ShopQuery,
} from "@/lib/catalog/shop-query";

/**
 * Crawlable pagination (PLAN.md §4.6). Links keep the active filters and sort,
 * so paging never silently changes what is being listed.
 */
export async function ShopPagination({
  query,
  pageCount,
}: {
  query: ShopQuery;
  pageCount: number;
}) {
  if (pageCount <= 1) return null;

  const t = await getTranslations("Shop");
  const tCommon = await getTranslations("Common");
  const pages = shopPageWindow(query.page, pageCount);

  return (
    <nav className="shop-pagination" aria-label={t("pagination")}>
      {query.page > 1 ? (
        <Link
          className="shop-pagination__step"
          href={shopHref(query, { page: query.page - 1 })}
          rel="prev"
        >
          {tCommon("previous")}
        </Link>
      ) : (
        <span className="shop-pagination__step shop-pagination__step--disabled">
          {tCommon("previous")}
        </span>
      )}

      <ol className="shop-pagination__pages">
        {pages.map((page, index) =>
          page === "gap" ? (
            <li key={`gap-${index}`} aria-hidden="true" className="shop-pagination__gap">
              …
            </li>
          ) : (
            <li key={page}>
              <Link
                className={
                  page === query.page
                    ? "shop-pagination__page shop-pagination__page--active"
                    : "shop-pagination__page"
                }
                href={shopHref(query, { page })}
                aria-label={t("pageLabel", { page })}
                aria-current={page === query.page ? "page" : undefined}
              >
                {page}
              </Link>
            </li>
          ),
        )}
      </ol>

      {query.page < pageCount ? (
        <Link
          className="shop-pagination__step"
          href={shopHref(query, { page: query.page + 1 })}
          rel="next"
        >
          {tCommon("next")}
        </Link>
      ) : (
        <span className="shop-pagination__step shop-pagination__step--disabled">
          {tCommon("next")}
        </span>
      )}
    </nav>
  );
}
