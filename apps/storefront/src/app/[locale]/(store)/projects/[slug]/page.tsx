import type { Metadata } from "next";
import Image from "next/image";
import { notFound, unstable_rethrow } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { ExploreLinks } from "@/components/site/explore-links";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";
import { CMS_CONTENT_LOCALE, getProjectBySlug } from "@/lib/cms/client";
import { firstParagraph, type CmsProject } from "@/lib/cms/projects";

/**
 * A project case study (§4.5 "Project case study", §9.8 item 2).
 *
 * Payload owns the copy: the brief, the process and (when present) the
 * challenge, result and client quote. The page renders **only** the sections an
 * editor actually filled in — an empty heading over an empty paragraph reads as
 * a half-built page, and the legacy copy in the CMS has a brief and a process
 * only.
 *
 * The rich-text reader in `@/lib/cms/projects` returns plain paragraphs; no HTML
 * from the CMS ever reaches the DOM.
 *
 * `instant = false` is the documented answer for this shape of route: `slug`
 * only exists at request time, so awaiting `params` inside the component is
 * runtime data and the compiler refuses to prerender the route as an instant
 * one (the same decision D-21 recorded for the checkout return route, and the
 * gallery page records for its signal-carrying read). The page renders when the
 * document arrives instead of behind a streaming shell.
 */
export const instant = false;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}): Promise<Metadata> {
  const { locale, slug } = await params;

  try {
    const project = await getProjectBySlug(locale, slug);
    if (!project) notFound();

    return {
      title: project.seoTitle ?? project.title,
      description: project.seoDescription ?? firstParagraph(project.brief) ?? undefined,
      alternates: {
        canonical: `/${locale}/projects/${slug}`,
        languages: {
          ro: `/ro/projects/${slug}`,
          en: `/en/projects/${slug}`,
        },
      },
    };
  } catch (error) {
    unstable_rethrow(error);
    return {};
  }
}

/** A labelled prose block, or nothing at all when the editor left it empty. */
function ProseBlock({ label, paragraphs }: { label: string; paragraphs: string[] }) {
  if (paragraphs.length === 0) return null;

  return (
    <div className="split__block">
      <p className="section-label">{label}</p>
      {paragraphs.map((paragraph, index) => (
        <p className="section-copy" key={index}>
          {paragraph}
        </p>
      ))}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;

  return (
    <div className="spec">
      <span className="spec__label">{label}</span>
      <span className="spec__value">{value}</span>
    </div>
  );
}

export default async function ProjectPage({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { locale, slug } = await params;
  const t = await getTranslations("Projects");
  const tNav = await getTranslations("Nav");
  const tCommon = await getTranslations("Common");
  const tPage = await getTranslations("ProjectsPage");
  const tExplore = await getTranslations("Explore");

  const project = await getProjectBySlug(locale, slug);
  if (!project) notFound();

  const untranslated = project.contentLocale !== locale;
  const photos: CmsProject["gallery"] = [
    ...(project.cover ? [project.cover] : []),
    ...project.gallery,
  ].filter(
    (image, index, all) => all.findIndex((candidate) => candidate.url === image.url) === index,
  );

  return (
    <>
      <div className="container">
        <Breadcrumbs
          locale={locale}
          label={tCommon("breadcrumb")}
          items={[
            { name: tNav("home"), href: "/" },
            { name: tPage("label"), href: "/projects" },
            { name: project.title, href: `/projects/${project.slug}` },
          ]}
        />
      </div>

      <PageHero
        label={
          untranslated
            ? t("caseStudy")
            : [project.client, project.location].filter(Boolean).join(" · ") || t("caseStudy")
        }
        title={project.title}
        intro={firstParagraph(project.brief) ?? undefined}
      />

      <section className="section section--flush">
        <div className="container">
          {untranslated ? (
            <p className="section-copy" data-content-locale={CMS_CONTENT_LOCALE}>
              {t("englishNote")}
            </p>
          ) : null}

          <div className="spec-grid">
            <Fact label={t("clientLabel")} value={project.client} />
            <Fact label={t("locationLabel")} value={project.location} />
            <Fact label={t("yearLabel")} value={project.year?.toString() ?? null} />
            <Fact
              label={t("servicesLabel")}
              value={project.services.length > 0 ? project.services.join(", ") : null}
            />
            <Fact label={t("materialsLabel")} value={project.materials} />
            <Fact label={t("durationLabel")} value={project.duration} />
          </div>

          {photos.length > 0 ? (
            <div className="gallery-grid">
              {photos.map((image) => (
                <figure className="gallery-card" key={image.url}>
                  <div className="gallery-card__media">
                    <Image
                      src={image.url}
                      alt={image.alt || t("imageAlt", { title: project.title })}
                      fill
                      sizes="(max-width: 720px) 100vw, 50vw"
                    />
                  </div>
                </figure>
              ))}
            </div>
          ) : null}

          <ProseBlock label={t("briefLabel")} paragraphs={project.brief} />
          <ProseBlock label={t("challengeLabel")} paragraphs={project.challenge} />
          <ProseBlock label={t("processLabel")} paragraphs={project.process} />
          <ProseBlock label={t("resultLabel")} paragraphs={project.result} />

          {project.clientQuote ? (
            <blockquote className="quote">
              <p className="quote__text">{project.clientQuote}</p>
              <footer className="quote__meta">
                {[project.client, project.location].filter(Boolean).join(" · ")}
              </footer>
            </blockquote>
          ) : null}

          <div className="section-intro">
            <div>
              <p className="section-label">{t("ctaTitle")}</p>
              <p className="section-copy">{t("ctaCopy")}</p>
            </div>
            <div className="split__actions">
              <Link className="btn btn--dark" href="/custom-printing">
                {t("ctaPrimary")}
              </Link>
              <Link className="link-arrow" href="/portrait-studio">
                {t("ctaSecondary")}
              </Link>
            </div>
          </div>

          <div className="split__actions">
            <Link className="link-arrow" href="/projects">
              {t("backToIndex")}
            </Link>
          </div>
        </div>
      </section>

      <ExploreLinks
        label={tExplore("linksLabel")}
        links={[
          { href: "/shop", label: tExplore("shop") },
          { href: "/materials", label: tExplore("materials") },
          { href: "/projects", label: tExplore("allProjects") },
        ]}
      />
    </>
  );
}
