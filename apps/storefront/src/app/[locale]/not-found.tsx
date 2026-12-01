import { getTranslations } from "next-intl/server";
import { AnnouncementBar } from "@/components/site/announcement-bar";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";
import { Link } from "@/i18n/navigation";
import { getNavCategories } from "@/lib/medusa/queries/nav";

export default async function NotFoundPage() {
  const t = await getTranslations("NotFound");
  const categories = await getNavCategories();

  return (
    <>
      <AnnouncementBar />
      <SiteHeader categories={categories} />
      <main id="main" className="section">
        <div className="container page-hero__inner">
          <p className="section-label">404</p>
          <h1 className="page-hero__title">{t("title")}</h1>
          <p className="page-hero__intro">{t("copy")}</p>
          <Link className="btn btn--dark" href="/" style={{ marginTop: 28 }}>
            {t("cta")}
          </Link>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
