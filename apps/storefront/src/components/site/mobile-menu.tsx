"use client";

import { useEffect, useRef } from "react";
import { ArrowUpRight, ChevronDown, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import type { NavCategory } from "@/lib/catalog/nav";
import { SECONDARY_NAV_ITEMS, isActivePath } from "./nav-links";
import { useOverlayDialog } from "@/components/ui/use-overlay-dialog";
import { useCurrentPath } from "./use-current-path";

/**
 * Mobile navigation (PLAN.md §4.3, §9.5): a full-screen dialog with the ten
 * disciplines as a native `<details>` accordion — disclosure semantics come from
 * the platform, so it works with a screen reader and without JavaScript.
 *
 * Each discipline links straight to its real category page; child links only
 * appear when the leaf has a public page, matching the mega menu.
 */
export function MobileMenu({
  categories,
  onClose,
}: {
  categories: NavCategory[];
  onClose: () => void;
}) {
  const t = useTranslations("Nav");
  const tCategories = useTranslations("Categories");
  const pathname = useCurrentPath();
  const panelRef = useOverlayDialog<HTMLDivElement>(true, onClose);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  const label = (handle: string, fallback: string) =>
    tCategories.has(handle) ? tCategories(handle) : fallback;

  return (
    <div className="mobile-menu" id="mobile-menu">
      <div
        className="mobile-menu__panel"
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("mainNavigation")}
      >
        <div className="mobile-menu__bar">
          <span className="eyebrow">{t("menu")}</span>
          <button
            ref={closeRef}
            type="button"
            className="header-action"
            aria-label={t("closeMenu")}
            onClick={onClose}
          >
            <X size={20} strokeWidth={1.6} aria-hidden="true" />
          </button>
        </div>

        <div className="mobile-menu__scroll">
          <section className="mobile-menu__section" aria-labelledby="mobile-shop-heading">
            <h2 className="eyebrow" id="mobile-shop-heading">
              {t("categoriesLabel")}
            </h2>

            <div className="mobile-cats">
              {categories.map((category) => (
                <details className="mobile-cat" key={category.handle}>
                  <summary>
                    <span className="mobile-cat__name">
                      {label(category.handle, category.name)}
                    </span>
                    <span className="mobile-cat__count">
                      {t("categoryCount", { count: category.count })}
                    </span>
                    <ChevronDown
                      size={16}
                      strokeWidth={1.7}
                      className="mobile-cat__chevron"
                      aria-hidden="true"
                    />
                  </summary>
                  <div className="mobile-cat__body">
                    {category.children.length > 0 ? (
                      <ul className="mobile-cat__subs">
                        {category.children.map((child) => (
                          <li key={child.handle}>
                            <Link href={child.href} onClick={onClose}>
                              {label(child.handle, child.name)}
                              <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
                            </Link>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    <Link
                      className="link-arrow mobile-cat__all"
                      href={`/shop/${category.handle}`}
                      onClick={onClose}
                    >
                      {t("explore", { name: label(category.handle, category.name) })}
                      <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
                    </Link>
                  </div>
                </details>
              ))}
            </div>
          </section>

          <section className="mobile-menu__section" aria-labelledby="mobile-more-heading">
            <h2 className="eyebrow" id="mobile-more-heading">
              {t("moreNavigation")}
            </h2>
            <nav className="mobile-menu__links" aria-label={t("moreNavigation")}>
              {SECONDARY_NAV_ITEMS.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={onClose}
                  aria-current={isActivePath(pathname, item.href) ? "page" : undefined}
                >
                  {t(item.key)}
                  <ArrowUpRight size={15} strokeWidth={1.6} aria-hidden="true" />
                </Link>
              ))}
            </nav>
          </section>
        </div>
      </div>
    </div>
  );
}
