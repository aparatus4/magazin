"use client";

import { useTranslations } from "next-intl";
import { Link, usePathname } from "@/i18n/navigation";

export const NAV_ITEMS = [
  { key: "shop", href: "/shop" },
  { key: "portrait", href: "/portrait-studio" },
  { key: "custom", href: "/custom-printing" },
  { key: "projects", href: "/projects" },
  { key: "studio", href: "/about" },
] as const;

function isActivePath(pathname: string | null, href: string) {
  if (!pathname) return false;
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function NavLinksBase({
  pathname,
  variant,
  onNavigate,
}: {
  pathname: string | null;
  variant: "desktop" | "mobile";
  onNavigate?: () => void;
}) {
  const t = useTranslations("Nav");

  return (
    <>
      {NAV_ITEMS.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          className={variant === "desktop" ? "nav-link" : "mobile-menu__link"}
          aria-current={
            isActivePath(pathname, item.href) ? "page" : undefined
          }
          onClick={onNavigate}
        >
          {t(item.key)}
        </Link>
      ))}
    </>
  );
}

/**
 * Reads the current pathname, which is request-time data under Cache
 * Components. Render inside <Suspense>; the fallback renders the same links
 * without the active state.
 */
export function NavLinks(props: {
  variant: "desktop" | "mobile";
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  return <NavLinksBase pathname={pathname} {...props} />;
}

export function NavLinksFallback(props: {
  variant: "desktop" | "mobile";
  onNavigate?: () => void;
}) {
  return <NavLinksBase pathname={null} {...props} />;
}
