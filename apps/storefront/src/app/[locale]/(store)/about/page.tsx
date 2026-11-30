import type { Metadata } from "next";
import { ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";

const VALUES = ["value1", "value2", "value3"] as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "AboutPage" });

  return {
    title: t("label"),
    description: t("metaDescription"),
    alternates: {
      canonical: `/${locale}/about`,
      languages: { ro: "/ro/about", en: "/en/about" },
    },
  };
}

export default async function AboutPage() {
  const t = await getTranslations("AboutPage");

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
          <p className="section-label">{t("valuesLabel")}</p>
          <div className="card-grid card-grid--three">
            {VALUES.map((value, index) => (
              <article className="info-card" key={value}>
                <span className="info-card__index">0{index + 1}</span>
                <h2>{t(`${value}Title`)}</h2>
                <p>{t(`${value}Copy`)}</p>
              </article>
            ))}
          </div>

          <Link className="btn btn--dark" href="/shop" style={{ marginTop: 32 }}>
            {t("cta")}
            <ArrowUpRight className="btn__arrow" size={16} strokeWidth={1.8} />
          </Link>
        </div>
      </section>
    </>
  );
}
