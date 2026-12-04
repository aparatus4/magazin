import type { Metadata } from "next";
import { ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { PageHero } from "@/components/ui/page-hero";
import { ExploreLinks } from "@/components/site/explore-links";
import { Link } from "@/i18n/navigation";

const MATERIALS = [
  { key: "resin", tone: "var(--lavender)" },
  { key: "filament", tone: "var(--sage)" },
  { key: "nylon", tone: "var(--stone)" },
] as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "MaterialsPage" });

  return {
    title: t("label"),
    description: t("metaDescription"),
    alternates: {
      canonical: `/${locale}/materials`,
      languages: { ro: "/ro/materials", en: "/en/materials" },
    },
  };
}

export default async function MaterialsPage() {
  const t = await getTranslations("MaterialsPage");
  const tExplore = await getTranslations("Explore");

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
          <div className="card-grid card-grid--three">
            {MATERIALS.map(({ key, tone }, index) => (
              <article
                className="info-card material-card"
                id={key}
                key={key}
                style={{ background: tone, borderColor: "transparent" }}
              >
                <span className="info-card__index">0{index + 1}</span>
                <h2>{t(`${key}Title`)}</h2>
                <p>{t(`${key}Copy`)}</p>
              </article>
            ))}
          </div>

          <div className="proof-band" style={{ marginTop: 32, minHeight: 0 }}>
            <p className="section-label">{t("careLabel")}</p>
            <p className="section-copy">{t("careCopy")}</p>
            <Link className="link-arrow" href="/shop">
              {t("cta")}
              <ArrowUpRight size={13} strokeWidth={1.7} />
            </Link>
          </div>
        </div>
      </section>

      <ExploreLinks
        label={tExplore("linksLabel")}
        links={[
          { href: "/shop", label: tExplore("shop") },
          { href: "/projects", label: tExplore("projects") },
          { href: "/custom-printing/quote", label: tExplore("customPrinting") },
        ]}
      />
    </>
  );
}
