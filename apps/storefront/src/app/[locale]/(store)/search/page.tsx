import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo/page-metadata";
import { getTranslations } from "next-intl/server";
import { reportPageView } from "@/lib/analytics/page-view";
import { ProductCard } from "@/components/product/product-card";
import { SearchForm } from "@/components/search/search-form";
import { SearchPagination } from "@/components/search/search-pagination";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";
import type { CatalogProduct } from "@/lib/medusa/mappers/product";
import { mapStoreProducts } from "@/lib/medusa/mappers/product";
import {
  getRomaniaRegion,
  listShopProducts,
  listTopLevelCategories,
} from "@/lib/medusa/queries/catalog";
import {
  parseSearchQuery,
  searchHref,
  searchIsEmpty,
  searchPageCount,
  SEARCH_PAGE_SIZE,
  type SearchSearchParams,
} from "@/lib/search/query";

/**
 * Search results are request-time state: the term lives in the query string and
 * every URL is noindex (PLAN.md §4.6), so the route is deliberately dynamic
 * rather than a prerendered shell.
 */
export const instant = false;

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchSearchParams>;
}): Promise<Metadata> {
  const { locale } = await params;
  const query = parseSearchQuery(await searchParams);
  const t = await getTranslations({ locale, namespace: "Search" });

  return {
    title: query.q ? t("resultsTitle", { query: query.q }) : t("label"),
    description: t("metaDescription"),
    // A term URL is a thin, unbounded duplicate of the catalogue, so it stays
    // out of the index; links are still followed (PLAN.md §4.6, §8.1).
    robots: { index: false, follow: true },
    // Without this the locale layout's canonical (`/{locale}`) would claim the
    // home page for every search URL. Search keeps a correct `og:url` and
    // canonical — a shared result link should name the page it came from — and
    // deliberately omits `hreflang` (`languages: null`): the ro/en pair would
    // advertise two URLs for a `noindex` route, which is the contradiction
    // `robots.ts` refuses to make for the sitemap.
    ...pageMetadata({ locale, path: "/search", languages: null }),
  };
}

interface Suggestion {
  handle: string;
  name: string;
}

export default async function SearchPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchSearchParams>;
}) {
  const { locale } = await params;
  const query = parseSearchQuery(await searchParams);
  const t = await getTranslations("Search");
  const tCommon = await getTranslations("Common");

  let products: CatalogProduct[] = [];
  let total = 0;
  let pageCount = 1;
  let degraded = false;
  let failed = false;
  let suggestions: Suggestion[] = [];

  try {
    const categories = await listTopLevelCategories();
    const tCategories = await getTranslations("Categories");

    suggestions = categories.map((category) => ({
      handle: category.handle,
      name: tCategories.has(category.handle)
        ? tCategories(category.handle)
        : category.name,
    }));

    if (!searchIsEmpty(query)) {
      const region = await getRomaniaRegion();
      if (!region) throw new Error("Romania region was not found.");

      const result = await listShopProducts({
        regionId: region.id,
        q: query.q,
        sort: "featured",
        offset: (query.page - 1) * SEARCH_PAGE_SIZE,
        limit: SEARCH_PAGE_SIZE,
      });

      products = mapStoreProducts(result.products);
      total = result.total;
      degraded = result.degraded;
      pageCount = searchPageCount(result.total);
    }
  } catch (cause) {
    console.error("[storefront] Failed to run the catalogue search.", cause);
    failed = true;
  }

  const showResults = !failed && !searchIsEmpty(query) && products.length > 0;
  const showNoResults = !failed && !searchIsEmpty(query) && products.length === 0;
  const beyondEnd = showNoResults && query.page > 1 && total > 0;

  /**
   * Search is measured by its outcome, never by its term (§9.5): a query string
   * is free text, so `result_count` is the only property either event carries.
   * A paged-past-the-end URL is neither a hit nor a miss, so it reports nothing.
   */
  const searchOutcome =
    searchIsEmpty(query) || failed
      ? null
      : products.length > 0
        ? { name: "search" as const, data: { result_count: Math.min(total, 1_000_000) } }
        : beyondEnd
          ? null
          : { name: "search_no_results" as const, data: { result_count: 0 } };

  if (searchOutcome) {
    await reportPageView({ name: searchOutcome.name, data: searchOutcome.data });
  }

  return (
    <>
      <PageHero
        label={t("label")}
        title={
          query.q
            ? t("resultsTitle", { query: query.q })
            : t.rich("title", { em: (chunks) => <em className="serif">{chunks}</em> })
        }
        intro={t("copy")}
      />

      <section className="section section--flush">
        <div className="container">
          <SearchForm locale={locale} defaultValue={query.q} />

          {failed ? (
            <div className="empty-band">
              <p>{t("error")}</p>
              <Link className="link-arrow" href="/shop">
                {tCommon("backToShop")}
              </Link>
            </div>
          ) : null}

          {showResults ? (
            <>
              <div className="shop-results-row">
                <p className="shop-results">
                  {t("results", { query: query.q, count: total })}
                </p>
                {suggestions.length ? (
                  <Link
                    className="link-arrow"
                    href={`/shop?q=${encodeURIComponent(query.q)}`}
                  >
                    {t("viewInShop")}
                  </Link>
                ) : null}
              </div>

              {degraded ? <p className="shop-note">{t("degraded")}</p> : null}

              <div className="shop-grid">
                {products.map((product) => (
                  <ProductCard key={product.id} product={product} locale={locale} headingLevel={2} />
                ))}
              </div>

              <SearchPagination query={query} pageCount={pageCount} />
            </>
          ) : null}

          {showNoResults && !beyondEnd ? (
            <div className="empty-band">
              <p>{t("noResults", { query: query.q })}</p>
              <p>{t("noResultsHint")}</p>
              <Link className="link-arrow" href={searchHref({ q: "", page: 1 })}>
                {t("clear")}
              </Link>
            </div>
          ) : null}

          {showNoResults && beyondEnd ? (
            <div className="empty-band">
              <p>{t("emptyPage")}</p>
              <Link className="link-arrow" href={searchHref(query, { page: 1 })}>
                {t("firstPage")}
              </Link>
            </div>
          ) : null}

          {!failed && searchIsEmpty(query) ? (
            <div className="empty-band">
              <p>{t("emptyQuery")}</p>
              <p>{t("emptyQueryHint")}</p>
              <Link className="link-arrow" href="/shop">
                {tCommon("backToShop")}
              </Link>
            </div>
          ) : null}

          {!failed && suggestions.length ? (
            <nav className="shop-chips" aria-label={t("suggestions")}>
              <span className="shop-chips__label">{t("suggestions")}</span>
              <div className="shop-chips__items">
                {suggestions.map((suggestion) => (
                  <Link
                    key={suggestion.handle}
                    className="shop-chip"
                    href={searchHref({ q: suggestion.name, page: 1 })}
                  >
                    {suggestion.name}
                  </Link>
                ))}
              </div>
            </nav>
          ) : null}
        </div>
      </section>
    </>
  );
}
