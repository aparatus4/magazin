import type { Metadata } from "next";
import { ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "ReviewsPage" });

  return {
    title: t("label"),
    description: t("metaDescription"),
    alternates: {
      canonical: `/${locale}/reviews`,
      languages: { ro: "/ro/reviews", en: "/en/reviews" },
    },
  };
}

export default async function ReviewsPage() {
  const t = await getTranslations("ReviewsPage");

  return (
    <>
      <PageHero
        label={t("label")}
        title={t.rich("title", {
          em: (chunks) => <em className="serif">{chunks}</em>,
        })}
        intro={t("intro")}
      />

      <section className="section section--flush">
        <div className="container">
          <div className="empty-band">
            <h2>{t("emptyTitle")}</h2>
            <p>{t("emptyCopy")}</p>
            <Link className="link-arrow" href="/shop">
              {t("cta")}
              <ArrowUpRight size={13} strokeWidth={1.7} />
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
