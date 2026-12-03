import { Search } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { SearchField } from "./search-field";

/**
 * The dedicated search form. It is a plain GET form so it works without
 * JavaScript, and it always submits to `/{locale}/search` (never `/shop`) so the
 * two result surfaces stay distinct (PLAN.md §4.6).
 *
 * The input itself is a small Client Component: it adds Meilisearch-backed
 * suggestions over `GET /api/search` (PLAN.md §9.5) while leaving the form's
 * no-JavaScript behaviour untouched.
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
        <SearchField
          defaultValue={defaultValue}
          placeholder={t("searchPlaceholder")}
          label={t("searchLabel")}
          cta={t("searchCta")}
        />
      </form>
    </div>
  );
}
