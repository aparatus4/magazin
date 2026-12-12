import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { PortraitPreview } from "@/components/portrait/portrait-preview";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";
import { COMMISSION_OPTIONS } from "@/lib/commissions/policy";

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
          <PortraitPreview
            sizes={[...COMMISSION_OPTIONS.size]}
            finishes={[...COMMISSION_OPTIONS.finish]}
            labels={{
              label: t("previewLabel"),
              note: t("previewNote"),
              size: t("previewSize"),
              finish: t("previewFinish"),
              loading: t("previewLoading"),
              hint: t("previewHint"),
              canvas: t("previewCanvas"),
              finishNames: {
                matte: t("finishMatte"),
                satin: t("finishSatin"),
              },
            }}
          />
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
