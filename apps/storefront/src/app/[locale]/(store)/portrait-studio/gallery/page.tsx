import type { Metadata } from "next";
import Image from "next/image";
import { getTranslations } from "next-intl/server";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";
import { listPublishedGallery } from "@/lib/commissions/reads";

/**
 * The gallery shows studio studies, labelled as such.
 *
 * §4.5 asks for "a gallery of real commissions (with permission)". Above the
 * studies, published customer works appear only when a customer's own recorded
 * marketing consent put them there (D-39): the derivative is published by staff
 * and withdrawn by the owner, and the read is anonymous — a display name is
 * optional, so most cards say only that it is a portrait commission.
 *
 * When nothing has been published the section is absent and the page is exactly
 * what it was: the studio's own renders and an honest note that no customer
 * portrait is on show yet. Inventing "real" portraits would be the one thing
 * this page must not do — the studio's credibility is the product.
 *
 * Images go through `/api/gallery/<public_asset_id>`, a 302 to a 300 s signed
 * URL, so a plain `<img>` is used on purpose: `next/image` would resolve the
 * redirect through the optimizer and cache bytes it must not hold.
 */
const STUDIES = ["classical", "floating"] as const;

/**
 * The gallery is a blocking route on purpose.
 *
 * `listPublishedGallery` is cached, but the read underneath it carries an
 * `AbortSignal.timeout` (a request-scoped render must not hang on a slow API),
 * and Next treats a signal-carrying fetch as runtime data even inside `use cache`
 * — so the page cannot prerender as an instant route and the clean build stops
 * on it. The documented answer is `instant = false` (the same one D-21 recorded
 * for the checkout return route): the page renders when its data arrives, which
 * is what a page whose only dynamic part is an optional strip of published work
 * should do. When the API is unreachable the read fails soft to `[]`, so a build
 * without a backend still produces the studies-only page.
 */
export const instant = false;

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

  // A failed read is an empty list: the studio studies below are the page.
  const works = await listPublishedGallery();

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
          {works.length > 0 ? (
            <div className="gallery-submissions">
              <p className="section-label">{t("galleryCustomerLabel")}</p>
              <h2 className="gallery-submissions__title">
                {t("galleryCustomerTitle")}
              </h2>
              <p className="gallery-submissions__intro">
                {t("galleryCustomerIntro")}
              </p>

              <div className="gallery-grid">
                {works.map((work) => {
                  const name = work.displayName;
                  return (
                    <figure className="gallery-card" key={work.publicAssetId}>
                      <div className="gallery-card__media">
                        {/* eslint-disable-next-line @next/next/no-img-element -- a 302 to a signed URL; the optimizer cannot follow it */}
                        <img
                          src={`/api/gallery/${work.publicAssetId}`}
                          alt={
                            name === null
                              ? t("galleryCustomerAltAnonymous")
                              : t("galleryCustomerAltNamed", { name })
                          }
                          loading="lazy"
                          decoding="async"
                        />
                      </div>
                      <figcaption>
                        <p className="gallery-card__title">
                          {name === null ? t("galleryAnonymousName") : name}
                        </p>
                        <p className="gallery-card__note">
                          {t("galleryCustomerNote")}
                        </p>
                      </figcaption>
                    </figure>
                  );
                })}
              </div>
            </div>
          ) : null}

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
