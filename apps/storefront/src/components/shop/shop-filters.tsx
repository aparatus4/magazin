import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import {
  SHOP_AVAILABILITIES,
  shopHref,
  type ShopQuery,
} from "@/lib/catalog/shop-query";

export interface ShopFilterCategory {
  handle: string;
  name: string;
}

function chipClassName(active: boolean): string {
  return active ? "shop-chip shop-chip--active" : "shop-chip";
}

/**
 * Server-rendered filters: every control is a real link, so the shop works
 * without JavaScript and every state stays a crawlable URL (PLAN.md §4.6).
 */
export async function ShopFilters({
  query,
  categories,
  showAvailability,
}: {
  query: ShopQuery;
  categories: ShopFilterCategory[];
  showAvailability: boolean;
}) {
  const t = await getTranslations("Shop");
  const tCategories = await getTranslations("Categories");
  const tAvailability = await getTranslations("Availability");

  return (
    <div className="shop-filters">
      <nav className="shop-chips" aria-label={t("filterCategory")}>
        <span className="shop-chips__label">{t("filterCategory")}</span>
        <div className="shop-chips__items">
          <Link
            className={chipClassName(!query.category)}
            href={shopHref(query, { category: null, page: 1 })}
            aria-current={!query.category ? "true" : undefined}
          >
            {t("allCategories")}
          </Link>
          {categories.map((category) => {
            const active = query.category === category.handle;
            const name = tCategories.has(category.handle)
              ? tCategories(category.handle)
              : category.name;

            return (
              <Link
                key={category.handle}
                className={chipClassName(active)}
                href={shopHref(query, {
                  category: active ? null : category.handle,
                  page: 1,
                })}
                aria-current={active ? "true" : undefined}
              >
                {name}
              </Link>
            );
          })}
        </div>
      </nav>

      {showAvailability ? (
        <nav className="shop-chips" aria-label={t("filterAvailability")}>
          <span className="shop-chips__label">{t("filterAvailability")}</span>
          <div className="shop-chips__items">
            {SHOP_AVAILABILITIES.map((availability) => {
              const active = query.availability === availability;

              return (
                <Link
                  key={availability}
                  className={chipClassName(active)}
                  href={shopHref(query, {
                    availability: active ? null : availability,
                    page: 1,
                  })}
                  aria-current={active ? "true" : undefined}
                >
                  {tAvailability(availability)}
                </Link>
              );
            })}
          </div>
        </nav>
      ) : null}
    </div>
  );
}
