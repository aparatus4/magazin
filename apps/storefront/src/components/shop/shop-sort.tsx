"use client";

import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import {
  SHOP_SORTS,
  parseShopQuery,
  shopHref,
  type ShopSort,
} from "@/lib/catalog/shop-query";

const SORT_LABEL_KEYS: Record<ShopSort, string> = {
  featured: "sortFeatured",
  newest: "sortNewest",
  "price-asc": "sortPriceAsc",
  "price-desc": "sortPriceDesc",
  title: "sortTitle",
};

/**
 * Sorting applies immediately when script is available and falls back to the
 * plain GET form otherwise: the form still submits, it just needs the button.
 */
export function ShopSortForm({ locale }: { locale: string }) {
  const t = useTranslations("Shop");
  const router = useRouter();
  const searchParams = useSearchParams();
  const query = parseShopQuery(Object.fromEntries(searchParams.entries()));

  return (
    <form
      className="shop-sort"
      method="get"
      action={`/${locale}/shop`}
      onSubmit={(event) => {
        event.preventDefault();
        const selected = String(new FormData(event.currentTarget).get("sort") ?? "");
        const { sort } = parseShopQuery({ sort: selected });
        router.replace(shopHref(query, { sort, page: 1 }), { scroll: false });
      }}
    >
      {query.q ? <input type="hidden" name="q" value={query.q} /> : null}
      {query.category ? (
        <input type="hidden" name="category" value={query.category} />
      ) : null}
      {query.availability ? (
        <input type="hidden" name="availability" value={query.availability} />
      ) : null}

      <label htmlFor="shop-sort">{t("sortLabel")}</label>
      <select
        id="shop-sort"
        name="sort"
        value={query.sort}
        onChange={(event) => event.currentTarget.form?.requestSubmit()}
      >
        {SHOP_SORTS.map((sort) => (
          <option key={sort} value={sort}>
            {t(SORT_LABEL_KEYS[sort])}
          </option>
        ))}
      </select>
      <button className="shop-sort__submit" type="submit">
        {t("sortApply")}
      </button>
    </form>
  );
}
