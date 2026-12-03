import type { Metadata } from "next";
import { ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { ProjectCard } from "@/components/projects/project-card";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";
import { listProjects, CMS_CONTENT_LOCALE } from "@/lib/cms/client";

/**
 * The project index (§4.5, §9.8 item 2).
 *
 * The list is editorial content read from Payload through a tagged `use cache`
 * read, so publishing a project in the CMS refreshes this page through the
 * signed revalidation webhook rather than a deploy.
 *
 * Two states have to be distinct and are:
 *
 * - **No CMS / no published projects** -> the designed empty band that says the
 *   case studies are coming, which is what the page showed before the CMS
 *   existed. It is not an error.
 * - **Projects exist but not in this locale** -> the list is served from the
 *   content locale with a visible note. Without the note a Romanian reader
 *   would be reading English copy that claims to be Romanian.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "ProjectsPage" });

  return {
    title: t("label"),
    description: t("metaDescription"),
    alternates: {
      canonical: `/${locale}/projects`,
      languages: { ro: "/ro/projects", en: "/en/projects" },
    },
  };
}

export default async function ProjectsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations("ProjectsPage");
  const tProjects = await getTranslations("Projects");

  const projects = await listProjects(locale);
  const untranslated = projects.some((project) => project.contentLocale !== locale);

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
          {projects.length > 0 ? (
            <>
              {untranslated ? (
                <p className="section-copy" data-content-locale={CMS_CONTENT_LOCALE}>
                  {tProjects("englishNote")}
                </p>
              ) : null}

              <div className="product-grid">
                {projects.map((project) => (
                  <ProjectCard key={project.slug} project={project} headingLevel={2} />
                ))}
              </div>
            </>
          ) : (
            <div className="empty-band">
              <h2>{t("emptyTitle")}</h2>
              <p>{t("emptyCopy")}</p>
              <Link className="link-arrow" href="/shop">
                {t("cta")}
                <ArrowUpRight size={13} strokeWidth={1.7} />
              </Link>
            </div>
          )}
        </div>
      </section>
    </>
  );
}
