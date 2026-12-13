import { ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { ProjectCard } from "@/components/projects/project-card";
import { Link } from "@/i18n/navigation";
import { listProjects } from "@/lib/cms/client";

/** How many case studies the home band shows (§4.4 band 7: "3 case studies"). */
const HOME_PROJECT_LIMIT = 3;

/**
 * The selected-projects band.
 *
 * Same source as `/projects`: the CMS. The band used to render an honest empty
 * state because no project content existed; now it renders up to three real
 * documents when the CMS has published any, and keeps exactly the same empty
 * band when it has not (an unconfigured CMS, or nothing published yet). That is
 * the point - the copy stays true in both states instead of the page promising
 * stories that may not exist.
 *
 * Like the catalogue bands, the read is a cached tag read, so publishing a
 * project in the CMS refreshes the band through the signed webhook rather than
 * a deploy.
 */
export async function ProjectsSection({ locale }: { locale: string }) {
  const t = await getTranslations("Home.Projects");
  const projects = (await listProjects(locale)).slice(0, HOME_PROJECT_LIMIT);

  return (
    <section className="section section--tight" aria-labelledby="projects-title">
      <div className="container">
        <div className="section-intro">
          <div>
            <p className="section-label">{t("label")}</p>
            <h2 className="section-title" id="projects-title">
              {t.rich("title", {
                em: (chunks) => <em className="serif">{chunks}</em>,
              })}
            </h2>
          </div>
          <div className="section-intro__aside">
            <p className="section-copy">{t("copy")}</p>
          </div>
        </div>

        {projects.length > 0 ? (
          <>
            <div className="product-grid">
              {projects.map((project) => (
                <ProjectCard key={project.slug} project={project} />
              ))}
            </div>
            <div className="split__actions">
              <Link className="link-arrow" href="/projects">
                {t("cta")}
                <ArrowUpRight size={13} strokeWidth={1.7} />
              </Link>
            </div>
          </>
        ) : (
          <div className="empty-band">
            <h3>{t("emptyTitle")}</h3>
            <p>{t("emptyCopy")}</p>
            <Link className="link-arrow" href="/projects">
              {t("cta")}
              <ArrowUpRight size={13} strokeWidth={1.7} />
            </Link>
          </div>
        )}
      </div>
    </section>
  );
}
