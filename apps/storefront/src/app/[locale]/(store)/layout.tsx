import { getTranslations } from "next-intl/server";
import { AnnouncementBar } from "@/components/site/announcement-bar";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";
import { getNavCategories } from "@/lib/medusa/queries/nav";

export default async function StoreLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const t = await getTranslations("Common");
  const categories = await getNavCategories();

  return (
    <>
      <a className="skip-link" href="#main">
        {t("skipToContent")}
      </a>
      <AnnouncementBar />
      <SiteHeader categories={categories} />
      <main id="main">{children}</main>
      <SiteFooter />
    </>
  );
}
