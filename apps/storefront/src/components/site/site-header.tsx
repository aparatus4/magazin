"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { Menu, Search, ShoppingBag, User, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { BrandMark } from "./brand-mark";
import { LocaleSwitcher, LocaleSwitcherFallback } from "./locale-switcher";
import { NavLinks, NavLinksFallback } from "./nav-links";

export function SiteHeader() {
  const t = useTranslations("Nav");
  const tHeader = useTranslations("Header");
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 16);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    };

    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const closeMenu = () => setMenuOpen(false);

  return (
    <header id="top" className={`site-header ${scrolled ? "is-scrolled" : ""}`}>
      <div className="header__inner container--wide">
        <Link className="brand" href="/" aria-label={tHeader("home")}>
          <BrandMark />
          <span className="brand__word">forma</span>
        </Link>

        <nav className="main-nav" aria-label={t("mainNavigation")}>
          <Suspense fallback={<NavLinksFallback variant="desktop" />}>
            <NavLinks variant="desktop" />
          </Suspense>
        </nav>

        <div className="header__actions">
          <Suspense fallback={<LocaleSwitcherFallback />}>
            <LocaleSwitcher />
          </Suspense>
          <Link className="header-action" href="/search" aria-label={tHeader("search")}>
            <Search size={18} strokeWidth={1.6} />
          </Link>
          <Link className="header-action" href="/account" aria-label={tHeader("account")}>
            <User size={18} strokeWidth={1.6} />
          </Link>
          <Link
            className="header-action header-action--bag"
            href="/cart"
            aria-label={tHeader("cart")}
          >
            <ShoppingBag size={18} strokeWidth={1.6} />
          </Link>
          <button
            ref={menuButtonRef}
            type="button"
            className="header-action header-action--menu"
            aria-label={menuOpen ? t("closeMenu") : t("openMenu")}
            aria-expanded={menuOpen}
            aria-controls="mobile-menu"
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? <X size={20} strokeWidth={1.6} /> : <Menu size={20} strokeWidth={1.6} />}
          </button>
        </div>
      </div>

      {menuOpen ? (
        <div className="mobile-menu" id="mobile-menu">
          <nav className="mobile-menu__nav" aria-label={t("mainNavigation")}>
            <NavLinks variant="mobile" onNavigate={closeMenu} />
          </nav>
          <div className="mobile-menu__foot">
            <LocaleSwitcher onSelect={closeMenu} />
          </div>
        </div>
      ) : null}
    </header>
  );
}
