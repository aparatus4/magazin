import type { Metadata } from "next";
import Image from "next/image";
import { getTranslations } from "next-intl/server";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";

const CAPABILITIES = ["cap1", "cap2", "cap3"] as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "CustomPage" });

  return {
    title: t("label"),
    description: t("metaDescription"),
    alternates: {
      canonical: `/${locale}/custom-printing`,
      languages: { ro: "/ro/custom-printing", en: "/en/custom-printing" },
    },
  };
}

export default async function CustomPrintingPage() {
  const t = await getTranslations("CustomPage");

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
        <div className="container">
          <div className="split split--reverse" style={{ marginBottom: 48 }}>
            <div className="split__media">
              <Image
                src="/renders/echo-house.jpg"
                alt={t("imageAlt")}
                fill
                sizes="(max-width: 1080px) 100vw, 50vw"
              />
            </div>
            <div className="split__copy">
              <p className="section-label">{t("capabilitiesLabel")}</p>
              <p className="section-copy">{t("intro")}</p>
            </div>
          </div>

          <div className="card-grid card-grid--three">
            {CAPABILITIES.map((capability, index) => (
              <article className="info-card" key={capability}>
                <span className="info-card__index">0{index + 1}</span>
                <h3>{t(`${capability}Title`)}</h3>
                <p>{t(`${capability}Copy`)}</p>
              </article>
            ))}
          </div>

          <div className="proof-band" style={{ marginTop: 32, minHeight: 0 }}>
            <p className="section-label">{t("quoteLabel")}</p>
            <p className="section-copy">{t("quoteCopy")}</p>
            <Link className="quote-next__back" href="/custom-printing/quote">
              {t("quoteCta")}
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
