"use client";

import { Search } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";

export function ShopSearchFormShell({
  locale,
  defaultQuery = "",
}: {
  locale: string;
  defaultQuery?: string;
}) {
  const t = useTranslations("Shop");

  return (
    <div className="shop-toolbar" id="search">
      <form
        className="shop-search"
        action={`/${locale}/shop`}
        method="get"
        role="search"
      >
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
 * <Suspense> boundary and echoes the active query back into the field.
 */
export function ShopSearchForm({ locale }: { locale: string }) {
  const searchParams = useSearchParams();
  const defaultQuery = (searchParams.get("q") ?? "").trim().slice(0, 80);

  return <ShopSearchFormShell locale={locale} defaultQuery={defaultQuery} />;
}
