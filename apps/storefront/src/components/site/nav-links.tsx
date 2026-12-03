"use client";

import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode, RefObject } from "react";
import { Link } from "@/i18n/navigation";
import { useCurrentPath } from "./use-current-path";

export const NAV_ITEMS = [
  { key: "shop", href: "/shop" },
  { key: "portrait", href: "/portrait-studio" },
  { key: "custom", href: "/custom-printing" },
  { key: "projects", href: "/projects" },
  { key: "studio", href: "/about" },
] as const;

/** The links that sit after Shop in the desktop bar and in the mobile menu. */
export const SECONDARY_NAV_ITEMS = NAV_ITEMS.filter((item) => item.key !== "shop");

export function isActivePath(pathname: string | null, href: string) {
  if (!pathname) return false;
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Desktop navigation. Shop is a disclosure trigger, not a link: the mega menu is
 * the only way to reach the ten disciplines, and the trigger owns
 * `aria-expanded`/`aria-controls` for keyboard and screen-reader users
 * (PLAN.md §9.5).
 *
 * The pathname comes from `useCurrentPath`, not `usePathname`, so the nav stays
 * a plain hydrating subtree (see `use-current-path.ts` for why).
 */
export function DesktopNav({
  shopOpen,
  onToggleShop,
  onCloseShop,
  shopButtonRef,
  children,
}: {
  shopOpen: boolean;
  onToggleShop: () => void;
  onCloseShop: () => void;
  shopButtonRef: RefObject<HTMLButtonElement | null>;
  /**
   * The mega menu panel, rendered here rather than as a sibling of the whole
   * header: a disclosure panel belongs in the tab order directly after the
   * button that opened it. As a sibling it came after the four other nav links,
   * so Tab from "Magazin" walked past its ten discipline links entirely — the
   * panel was visible but unreachable by keyboard (WCAG 2.1.1).
   */
  children?: ReactNode;
}) {
  const t = useTranslations("Nav");
  const pathname = useCurrentPath();
  const shopActive = isActivePath(pathname, "/shop");

  return (
    <nav className="main-nav" aria-label={t("mainNavigation")}>
      <button
        ref={shopButtonRef}
        type="button"
        className={`nav-link nav-link--trigger${shopActive ? " is-current" : ""}`}
        aria-expanded={shopOpen}
        aria-controls="shop-mega-menu"
        onClick={onToggleShop}
      >
        {t("shop")}
        <ChevronDown size={14} strokeWidth={1.8} className="nav-link__chevron" aria-hidden="true" />
      </button>

      {children}

      {SECONDARY_NAV_ITEMS.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          className="nav-link"
          aria-current={isActivePath(pathname, item.href) ? "page" : undefined}
          onClick={onCloseShop}
        >
          {t(item.key)}
        </Link>
      ))}
    </nav>
  );
}
