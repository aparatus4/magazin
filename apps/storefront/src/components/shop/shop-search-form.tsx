"use client";

import { Search } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { parseShopQuery } from "@/lib/catalog/shop-query";

export function ShopSearchFormShell({
  locale,
  defaultQuery = "",
  preserve = {},
}: {
  locale: string;
  defaultQuery?: string;
  /** Filters already applied, so searching narrows instead of resetting them. */
  preserve?: Record<string, string>;
}) {
  const t = useTranslations("Shop");

  return (
    <div className="shop-search-row" id="search">
      <form
        className="shop-search"
        action={`/${locale}/shop`}
        method="get"
        role="search"
      >
        {Object.entries(preserve).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        <Search size={16} strokeWidth={1.7} aria-hidden="true" />
        <label className="visually-hidden" htmlFor="shop-q">
          {t("searchLabel")}
        </label>
        <input
          id="shop-q"
          name="q"
          defaultValue={defaultQuery}
          placeholder={t("searchPlaceholder")}
          maxLength={80}
          autoComplete="off"
        />
        <button className="shop-search__submit" type="submit">
          {t("searchCta")}
        </button>
      </form>

      {defaultQuery ? (
        <Link className="link-arrow" href="/shop">
          {t("clear")}
        </Link>
      ) : null}
    </div>
  );
}

/**
 * Search params are request-time data, so this reads them behind a
 * <Suspense> boundary, echoes the active query back into the field, and carries
 * the active filters along as hidden inputs.
 */
export function ShopSearchForm({ locale }: { locale: string }) {
  const searchParams = useSearchParams();
  const query = parseShopQuery(Object.fromEntries(searchParams.entries()));
  const preserve: Record<string, string> = {};

  if (query.category) preserve.category = query.category;
  if (query.availability) preserve.availability = query.availability;
  if (query.sort !== "featured") preserve.sort = query.sort;

  return (
    <ShopSearchFormShell
      locale={locale}
      defaultQuery={query.q}
      preserve={preserve}
    />
  );
}
