"use client";

import { ArrowUpRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import type { NavCategory } from "@/lib/catalog/nav";

/**
 * Desktop mega menu (PLAN.md §4.3, §9.5).
 *
 * A disclosure panel under the sticky header, not a modal: it holds no focus and
 * traps nothing, so Tab simply walks into the ten discipline links. The parent
 * owns the open state and the trigger's `aria-expanded`, closes on Escape,
 * outside click and navigation, and returns focus to the trigger.
 *
 * Links are real routes only. A discipline with a suppressed leaf carries no
 * child links, and the count is the live catalogue count from Medusa — never a
 * marketing number.
 */
export function MegaMenu({
  categories,
  onNavigate,
}: {
  categories: NavCategory[];
  onNavigate: () => void;
}) {
  const t = useTranslations("Nav");
  const tCategories = useTranslations("Categories");

  const label = (handle: string, fallback: string) =>
    tCategories.has(handle) ? tCategories(handle) : fallback;

  return (
    <div className="mega" id="shop-mega-menu">
      <div className="mega__inner container--wide">
        <div className="mega__head">
          <p className="eyebrow">{t("categoriesLabel")}</p>
          <Link className="link-arrow" href="/shop" onClick={onNavigate}>
            {t("allObjects")}
            <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
          </Link>
        </div>

        <ul className="mega__grid">
          {categories.map((category) => (
            <li className="mega-card" key={category.handle}>
              <Link
                className="mega-card__link"
                href={`/shop/${category.handle}`}
                onClick={onNavigate}
              >
                <span className="mega-card__name">
                  {label(category.handle, category.name)}
                </span>
                <span className="mega-card__count">
                  {t("categoryCount", { count: category.count })}
                </span>
              </Link>

              {category.children.length > 0 ? (
                <ul className="mega-card__subs">
                  {category.children.map((child) => (
                    <li key={child.handle}>
                      <Link href={child.href} onClick={onNavigate}>
                        {label(child.handle, child.name)}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>

        <div className="mega__foot">
          <Link className="mega__foot-link" href="/collections" onClick={onNavigate}>
            {t("collections")}
            <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
          </Link>
          <Link className="mega__foot-link" href="/portrait-studio" onClick={onNavigate}>
            {t("portrait")}
            <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
          </Link>
        </div>
      </div>
    </div>
  );
}
