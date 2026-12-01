import type { Metadata } from "next";
import Image from "next/image";
import { getTranslations } from "next-intl/server";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";

/**
 * The gallery shows studio studies, labelled as such.
 *
 * §4.5 asks for "a gallery of real commissions (with permission)". No customer
 * has granted that permission yet, so the page shows the studio's own renders
 * and says plainly that a customer's likeness appears only with their written
 * consent. Inventing "real" portraits would be the one thing this page must not
 * do — the studio's credibility is the product.
 */
const STUDIES = ["classical", "floating"] as const;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "PortraitPage" });

  return {
    title: t("galleryMetaTitle"),
    description: t("galleryMetaDescription"),
    alternates: {
      canonical: `/${locale}/portrait-studio/gallery`,
      languages: {
        ro: "/ro/portrait-studio/gallery",
        en: "/en/portrait-studio/gallery",
      },
    },
  };
}

export default async function PortraitGalleryPage() {
  const t = await getTranslations("PortraitPage");

  return (
    <>
      <PageHero
        label={t("galleryLabel")}
        title={t.rich("galleryTitle", {
          em: (chunks) => <em className="serif">{chunks}</em>,
        })}
        intro={t("galleryIntro")}
      />

      <section className="section section--flush">
        <div className="container">
          <div className="gallery-grid">
            {STUDIES.map((study) => (
              <figure className="gallery-card" key={study}>
                <div className="gallery-card__media">
                  <Image
                    src={
                      study === "classical"
                        ? "/renders/portrait-bust.jpg"
                        : "/renders/project-maya.jpg"
                    }
                    alt={t(`gallery_${study}_alt`)}
                    fill
                    sizes="(max-width: 720px) 100vw, 50vw"
                  />
                </div>
                <figcaption>
                  <p className="gallery-card__title">{t(`gallery_${study}_title`)}</p>
                  <p className="gallery-card__copy">{t(`gallery_${study}_copy`)}</p>
                  <p className="gallery-card__note">{t("galleryStudyTag")}</p>
                </figcaption>
              </figure>
            ))}
          </div>

          <div className="portrait-consent-note">
            <p className="section-label">{t("galleryPermissionLabel")}</p>
            <p className="section-copy">{t("galleryPermissionCopy")}</p>
          </div>

          <div className="split__actions">
            <Link className="btn btn--dark" href="/portrait-studio/start">
              {t("ctaStart")}
            </Link>
            <Link className="link-arrow" href="/portrait-studio">
              {t("backToStudio")}
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
