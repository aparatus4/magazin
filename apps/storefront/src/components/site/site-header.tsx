"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { Menu, Search, ShoppingBag, User, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import type { NavCategory } from "@/lib/catalog/nav";
import { BrandMark } from "./brand-mark";
import { LocaleSwitcher, LocaleSwitcherFallback } from "./locale-switcher";
import { MegaMenu } from "./mega-menu";
import { MobileMenu } from "./mobile-menu";
import { DesktopNav } from "./nav-links";
import { SearchOverlay } from "@/components/search/search-overlay";

/**
 * Site header (PLAN.md §4.3, §9.5).
 *
 * Owns the three overlays and guarantees at most one is open, so Escape and
 * focus return never fight over the same event:
 * - the desktop mega menu — a disclosure panel (no focus trap);
 * - the mobile accordion menu — a modal dialog;
 * - the site-wide search overlay — a modal dialog reusing `SearchField`.
 *
 * The category tree arrives as a prop from the server layout; this component
 * never talks to Medusa.
 */
export function SiteHeader({ categories }: { categories: NavCategory[] }) {
  const t = useTranslations("Nav");
  const tHeader = useTranslations("Header");

  const [scrolled, setScrolled] = useState(false);
  const [megaOpen, setMegaOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  const headerRef = useRef<HTMLElement>(null);
  const shopButtonRef = useRef<HTMLButtonElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 16);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // A new page always starts with every overlay closed — this is enforced by
  // each overlay's own navigation handlers, so no pathname effect is needed.

  // Mega menu: Escape returns focus to its trigger; a click outside closes it.
  useEffect(() => {
    if (!megaOpen) return;

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMegaOpen(false);
        shopButtonRef.current?.focus();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && headerRef.current?.contains(event.target)) {
        return;
      }
      setMegaOpen(false);
    };

    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [megaOpen]);

  const openMega = () => {
    setMenuOpen(false);
    setSearchOpen(false);
    setMegaOpen(true);
  };

  const openMenu = () => {
    setMegaOpen(false);
    setSearchOpen(false);
    setMenuOpen(true);
  };

  const openSearch = () => {
    setMegaOpen(false);
    setMenuOpen(false);
    setSearchOpen(true);
  };

  return (
    <header ref={headerRef} id="top" className={`site-header ${scrolled ? "is-scrolled" : ""}`}>
      <div className="header__inner container--wide">
        <Link className="brand" href="/" aria-label={tHeader("home")}>
          <BrandMark />
          <span className="brand__word">forma</span>
        </Link>

        <DesktopNav
          shopOpen={megaOpen}
          shopButtonRef={shopButtonRef}
          onToggleShop={() => (megaOpen ? setMegaOpen(false) : openMega())}
          onCloseShop={() => setMegaOpen(false)}
        >
          {/* Passed *into* the nav so tab order runs trigger → panel. It is
              absolutely positioned against the header, not laid out in this row. */}
          {megaOpen ? (
            <MegaMenu categories={categories} onNavigate={() => setMegaOpen(false)} />
          ) : null}
        </DesktopNav>

        <div className="header__actions">
          <Suspense fallback={<LocaleSwitcherFallback />}>
            <LocaleSwitcher />
          </Suspense>
          <button
            ref={searchButtonRef}
            type="button"
            className="header-action"
            aria-label={t("openSearch")}
            aria-expanded={searchOpen}
            onClick={openSearch}
          >
            <Search size={18} strokeWidth={1.6} aria-hidden="true" />
          </button>
          <Link className="header-action" href="/account" aria-label={tHeader("account")}>
            <User size={18} strokeWidth={1.6} aria-hidden="true" />
          </Link>
          <Link
            className="header-action header-action--bag"
            href="/cart"
            aria-label={tHeader("cart")}
          >
            <ShoppingBag size={18} strokeWidth={1.6} aria-hidden="true" />
          </Link>
          <button
            ref={menuButtonRef}
            type="button"
            className="header-action header-action--menu"
            aria-label={menuOpen ? t("closeMenu") : t("openMenu")}
            aria-expanded={menuOpen}
            aria-controls="mobile-menu"
            onClick={() => (menuOpen ? setMenuOpen(false) : openMenu())}
          >
            {menuOpen ? (
              <X size={20} strokeWidth={1.6} aria-hidden="true" />
            ) : (
              <Menu size={20} strokeWidth={1.6} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {menuOpen ? (
        <MobileMenu categories={categories} onClose={() => setMenuOpen(false)} />
      ) : null}

      {searchOpen ? (
        <SearchOverlay onClose={() => setSearchOpen(false)} returnFocusTo={searchButtonRef} />
      ) : null}
    </header>
  );
}
