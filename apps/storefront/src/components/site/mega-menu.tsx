"use client";

import { ArrowRight, ArrowUpRight } from "lucide-react";
import Image from "next/image";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { Link } from "@/i18n/navigation";
import type { NavCategory } from "@/lib/catalog/nav";
import { disciplineVisual } from "@/lib/visual/discipline-visuals";

/**
 * Desktop mega menu (PLAN.md §4.3, §9.10 VF-11).
 *
 * The concept's two-pane form: a rail of the ten disciplines on the left, a
 * detail pane for the active one on the right. The pane follows the pointer and
 * the keyboard — hovering or focusing a rail row selects it — and the rail row
 * is still the link, so Enter and a click both navigate.
 *
 * It stays a disclosure, not a modal: no focus trap, Tab walks the rail and then
 * the pane's links, Escape is handled by the header and returns focus to the
 * trigger. Counts are the live Medusa counts and the pills are only leaves that
 * already passed the public leaf rule, so nothing here can 404.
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
  const tDisciplines = useTranslations("Home.Disciplines");

  const [activeHandle, setActiveHandle] = useState(categories[0]?.handle ?? "");
  const active = categories.find((category) => category.handle === activeHandle) ?? categories[0];

  const label = (handle: string, fallback: string) =>
    tCategories.has(handle) ? tCategories(handle) : fallback;

  if (!active) return null;

  const visual = disciplineVisual(active.handle);
  const ActiveIcon = visual.icon;
  const activeName = label(active.handle, active.name);

  return (
    <div className="mega" id="shop-mega-menu">
      <div className="mega__inner container--wide">
        <div className="mega__head">
          <p className="eyebrow">{t("railLabel")}</p>
          <Link className="link-arrow" href="/shop" onClick={onNavigate}>
            {t("allObjects")}
            <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
          </Link>
        </div>

        <div className="mega__body">
          <ul className="mega__rail" aria-label={t("shopMenu")}>
            {categories.map((category) => {
              const itemVisual = disciplineVisual(category.handle);
              const ItemIcon = itemVisual.icon;
              const isActive = category.handle === active.handle;

              return (
                <li key={category.handle}>
                  <Link
                    className={`mega-rail__item ${isActive ? "is-active" : ""}`}
                    href={`/shop/${category.handle}`}
                    onClick={onNavigate}
                    onMouseEnter={() => setActiveHandle(category.handle)}
                    onFocus={() => setActiveHandle(category.handle)}
                    aria-current={isActive ? "true" : undefined}
                  >
                    <span
                      className="mega-rail__icon"
                      style={{ background: itemVisual.tint }}
                      aria-hidden="true"
                    >
                      <ItemIcon size={16} strokeWidth={1.6} />
                    </span>
                    <span className="mega-rail__name">
                      {label(category.handle, category.name)}
                    </span>
                    <span className="mega-rail__count">
                      {t("categoryCount", { count: category.count })}
                    </span>
                    <ArrowRight
                      className="mega-rail__arrow"
                      size={14}
                      strokeWidth={1.6}
                      aria-hidden="true"
                    />
                  </Link>
                </li>
              );
            })}
            <li className="mega__rail-note">
              <span className="live-dot" aria-hidden="true" />
              <span>{t("railNote")}</span>
            </li>
          </ul>

          <div className="mega__detail" key={active.handle}>
            <div className="mega-detail__head">
              <span
                className="mega-detail__badge"
                style={{ background: visual.tint }}
                aria-hidden="true"
              >
                <ActiveIcon size={21} strokeWidth={1.6} />
              </span>
              <div>
                <h2 className="mega-detail__title">{activeName}</h2>
                <p className="mega-detail__count">
                  {t("categoryCount", { count: active.count })}
                </p>
              </div>
            </div>

            <p className="mega-detail__tagline">{tDisciplines(`taglines.${active.handle}`)}</p>

            {active.children.length ? (
              <div className="mega-detail__subs">
                {active.children.map((child) => (
                  <Link key={child.handle} href={child.href} onClick={onNavigate}>
                    {label(child.handle, child.name)}
                  </Link>
                ))}
              </div>
            ) : active.displayChildren.length ? (
              <div className="mega-detail__subs">
                {active.displayChildren.slice(0, 6).map((child) => (
                  <span key={child.handle}>{label(child.handle, child.name)}</span>
                ))}
              </div>
            ) : null}

            {visual.featuredImage ? (
              <Link
                className="mega-detail__feature"
                href={`/shop/${active.handle}`}
                onClick={onNavigate}
              >
                <span className="mega-detail__feature-media">
                  <Image src={visual.featuredImage} alt="" fill sizes="320px" />
                </span>
                <span className="mega-detail__feature-copy">
                  <span className="mega-detail__feature-tag">{t("featuredLabel")}</span>
                  <span className="mega-detail__feature-title">{activeName}</span>
                  <span className="mega-detail__feature-link">
                    {t("explore", { name: activeName })}
                    <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
                  </span>
                </span>
              </Link>
            ) : null}

            <Link className="mega-detail__all" href={`/shop/${active.handle}`} onClick={onNavigate}>
              {t("explore", { name: activeName })}
              <ArrowUpRight size={14} strokeWidth={1.7} aria-hidden="true" />
            </Link>
          </div>
        </div>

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
