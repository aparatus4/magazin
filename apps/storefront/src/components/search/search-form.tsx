import { Search } from "lucide-react";
import { getTranslations } from "next-intl/server";

/**
 * The dedicated search form. It is a plain GET form so it works without
 * JavaScript, and it always submits to `/{locale}/search` (never `/shop`) so the
 * two result surfaces stay distinct (PLAN.md §4.6).
 */
export async function SearchForm({
  locale,
  defaultValue = "",
}: {
  locale: string;
  defaultValue?: string;
}) {
  const t = await getTranslations("Search");

  return (
    <div className="shop-search-row">
      <form
        className="shop-search"
        action={`/${locale}/search`}
        method="get"
        role="search"
      >
        <Search size={16} strokeWidth={1.7} aria-hidden="true" />
        <label className="visually-hidden" htmlFor="search-q">
          {t("searchLabel")}
        </label>
        <input
          id="search-q"
          name="q"
          type="search"
          defaultValue={defaultValue}
          placeholder={t("searchPlaceholder")}
          maxLength={80}
          autoComplete="off"
        />
        <button className="shop-search__submit" type="submit">
          {t("searchCta")}
        </button>
      </form>
    </div>
  );
}
