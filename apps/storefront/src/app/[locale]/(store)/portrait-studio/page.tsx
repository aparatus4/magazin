import type { Metadata } from "next";
import Image from "next/image";
import { getTranslations } from "next-intl/server";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";

const STEPS = ["step1", "step2", "step3", "step4"] as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "PortraitPage" });

  return {
    title: t("label"),
    description: t("metaDescription"),
    alternates: {
      canonical: `/${locale}/portrait-studio`,
      languages: { ro: "/ro/portrait-studio", en: "/en/portrait-studio" },
    },
  };
}

export default async function PortraitStudioPage() {
  const t = await getTranslations("PortraitPage");

  return (
    <>
      <PageHero
        label={t("label")}
        title={t.rich("title", {
          em: (chunks) => <em className="serif">{chunks}</em>,
        })}
        intro={t("intro")}
      />

      <section className="section section--tight">
        <div className="container split">
          <div className="split__media split__media--tall">
            <Image
              src="/renders/portrait-bust.jpg"
              alt={t("imageAlt")}
              fill
              sizes="(max-width: 1080px) 100vw, 50vw"
            />
          </div>
          <div className="split__copy">
            <p className="section-label">{t("sizesLabel")}</p>
            <p className="section-copy">{t("sizes")}</p>
            <p className="section-label" style={{ marginTop: 28 }}>
              {t("pricingLabel")}
            </p>
            <p className="section-copy">{t("pricing")}</p>
            <p className="section-copy section-copy--quiet">{t("artistNote")}</p>
            <div className="split__actions">
              <Link className="btn btn--dark split__cta" href="/portrait-studio/start">
                {t("ctaStart")}
              </Link>
              <Link className="link-arrow" href="/portrait-studio/gallery">
                {t("ctaGallery")}
              </Link>
            </div>
          </div>
        </div>
      </section>

      <section className="section section--tight" id="process">
        <div className="container">
          <p className="section-label">{t("processLabel")}</p>
          <div className="card-grid">
            {STEPS.map((step, index) => (
              <article className="info-card" key={step}>
                <span className="info-card__index">0{index + 1}</span>
                <h2>{t(`${step}Title`)}</h2>
                <p>{t(`${step}Copy`)}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="section section--tight">
        <div className="container portrait-cta">
          <div>
            <p className="section-label">{t("startLabel")}</p>
            <h2 className="portrait-cta__title">{t("startTitle")}</h2>
            <p className="section-copy">{t("startCopy")}</p>
          </div>
          <Link className="btn btn--dark" href="/portrait-studio/start">
            {t("ctaStart")}
          </Link>
        </div>
      </section>
    </>
  );
}
