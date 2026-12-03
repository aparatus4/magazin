import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { QuoteStart } from "@/components/quote/quote-start";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";

/**
 * `/custom-printing/quote` (PLAN.md §9.7 item 2572).
 *
 * Today this page is the model check: a local, non-authoritative preview that
 * never leaves the browser. The quote itself — options, upload, measured
 * analysis, price — is built by the items that own those decisions, and the
 * copy here says so instead of promising an instant estimate the studio has not
 * approved.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "QuotePage" });

  return {
    title: t("label"),
    description: t("metaDescription"),
    alternates: {
      canonical: `/${locale}/custom-printing/quote`,
      languages: { ro: "/ro/custom-printing/quote", en: "/en/custom-printing/quote" },
    },
  };
}

export default async function QuotePage() {
  const t = await getTranslations("QuotePage");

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
          <div className="quote-layout">
            <QuoteStart
              labels={{
                choose: t("choose"),
                hint: t("hint"),
                remove: t("remove"),
                selected: t("selected"),
                empty: t("empty"),
                preview: {
                  title: t("previewTitle"),
                  pending: t("previewPending"),
                  parsing: t("previewParsing"),
                  triangles: t("previewTriangles"),
                  extent: t("previewExtent"),
                  unitsNote: t("previewUnits"),
                  canvasAlt: t("previewAlt"),
                  skippedTooLarge: t("previewTooLarge"),
                  skippedUnsupported: t("previewUnsupported"),
                  skippedEmpty: t("previewEmpty"),
                  failedParse: t("previewFailed"),
                  failedTimeout: t("previewTimeout"),
                  failedTooComplex: t("previewTooComplex"),
                  failedWebgl: t("previewWebgl"),
                  retry: t("retry"),
                },
              }}
            />

            <aside className="quote-next">
              <p className="section-label">{t("nextTitle")}</p>
              <ol className="quote-next__list">
                <li>{t("next1")}</li>
                <li>{t("next2")}</li>
                <li>{t("next3")}</li>
              </ol>
              <Link className="quote-next__back" href="/custom-printing">
                {t("back")}
              </Link>
            </aside>
          </div>
        </div>
      </section>
    </>
  );
}
