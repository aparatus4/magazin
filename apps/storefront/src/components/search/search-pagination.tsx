import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { searchHref, type SearchQuery } from "@/lib/search/query";

/**
 * Crawlable paging for the search route. Every step is a real link that keeps
 * the term, so the results stay shareable and work without JavaScript.
 */
export async function SearchPagination({
  query,
  pageCount,
}: {
  query: SearchQuery;
  pageCount: number;
}) {
  if (pageCount <= 1) return null;

  const t = await getTranslations("Search");
  const tCommon = await getTranslations("Common");

  return (
    <nav className="shop-pagination" aria-label={t("pagination")}>
      {query.page > 1 ? (
        <Link
          className="shop-pagination__step"
          href={searchHref(query, { page: query.page - 1 })}
          rel="prev"
        >
          {tCommon("previous")}
        </Link>
      ) : (
        <span className="shop-pagination__step shop-pagination__step--disabled">
          {tCommon("previous")}
        </span>
      )}

      <p className="shop-results">
        {t("pageOf", { page: query.page, total: pageCount })}
      </p>

      {query.page < pageCount ? (
        <Link
          className="shop-pagination__step"
          href={searchHref(query, { page: query.page + 1 })}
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
