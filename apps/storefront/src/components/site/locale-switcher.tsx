"use client";

import { useLocale, useTranslations } from "next-intl";
import { Link, usePathname } from "@/i18n/navigation";
import { routing } from "@/i18n/routing";

function LocaleLinks({
  locale,
  pathname,
  onSelect,
}: {
  locale: string;
  pathname: string | null;
  onSelect?: () => void;
}) {
  const t = useTranslations("Header");

  return (
    <div className="locale-switcher" aria-label={t("language")}>
      {routing.locales.map((candidate) => {
        const label = candidate === "ro" ? t("romanian") : t("english");

        if (pathname === null) {
          return (
            <span
              key={candidate}
              className="locale-switcher__link"
              aria-current={candidate === locale ? "true" : undefined}
              title={label}
            >
              {candidate}
            </span>
          );
        }

        return (
          <Link
            key={candidate}
            href={pathname}
            locale={candidate}
            className="locale-switcher__link"
            aria-current={candidate === locale ? "true" : undefined}
            title={label}
            onClick={onSelect}
          >
            {candidate}
          </Link>
        );
      })}
    </div>
  );
}

/**
 * Preserves the current page when switching language, so it reads the
 * pathname (request-time data). Render inside <Suspense>.
 */
export function LocaleSwitcher({ onSelect }: { onSelect?: () => void }) {
  const locale = useLocale();
  const pathname = usePathname();

  return <LocaleLinks locale={locale} pathname={pathname} onSelect={onSelect} />;
}

export function LocaleSwitcherFallback() {
  const locale = useLocale();

  return <LocaleLinks locale={locale} pathname={null} />;
}
