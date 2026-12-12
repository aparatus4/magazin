import { ArrowUp } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { CATEGORY_HANDLES } from "@/lib/catalog/categories";
import { AnalyticsConsentToggle } from "../analytics/consent-toggle";
import { Wordmark } from "./wordmark";

const FOOTER_CATEGORIES = CATEGORY_HANDLES.slice(0, 5);

export async function SiteFooter() {
  const t = await getTranslations("Footer");
  const tCategories = await getTranslations("Categories");

  return (
    <footer className="site-footer grain">
      <div className="container">
        <div className="footer__top">
          <div className="footer__brand">
            <Link className="footer__logo" href="/" aria-label={t("home")}>
              <Wordmark className="wordmark wordmark--footer" />
            </Link>
            <p className="footer__blurb">{t("blurb")}</p>
            <span className="footer__market">
              <span className="live-dot" aria-hidden="true" />
              {t("market")}
            </span>
          </div>

          <nav className="footer__col" aria-label={t("shop")}>
            <p className="footer__col-title">{t("shop")}</p>
            <Link href="/shop">{t("allObjects")}</Link>
            {FOOTER_CATEGORIES.map((handle) => (
              <Link key={handle} href={`/shop/${handle}`}>
                {tCategories.has(handle) ? tCategories(handle) : handle}
              </Link>
            ))}
          </nav>

          <nav className="footer__col" aria-label={t("studio")}>
            <p className="footer__col-title">{t("studio")}</p>
            <Link href="/portrait-studio">{t("portrait")}</Link>
            <Link href="/custom-printing">{t("custom")}</Link>
            <Link href="/projects">{t("projects")}</Link>
            <Link href="/about">{t("about")}</Link>
          </nav>

          <nav className="footer__col" aria-label={t("support")}>
            <p className="footer__col-title">{t("support")}</p>
            <Link href="/materials">{t("materials")}</Link>
            <Link href="/reviews">{t("reviews")}</Link>
            <Link href="/shop">{t("allObjects")}</Link>
          </nav>
        </div>

        <div className="footer__wordmark" aria-hidden="true">
          <Wordmark className="wordmark wordmark--mega" spotlight />
        </div>

        <div className="footer__bottom">
          <p>{t("legal")}</p>
          <AnalyticsConsentToggle
            labels={{
              title: t("analyticsTitle"),
              on: t("analyticsOn"),
              off: t("analyticsOff"),
              optIn: t("analyticsOptIn"),
              optOut: t("analyticsOptOut"),
            }}
          />
          <a className="link-arrow" href="#top">
            {t("backToTop")}
            <ArrowUp size={13} strokeWidth={1.7} />
          </a>
        </div>
      </div>
    </footer>
  );
}
