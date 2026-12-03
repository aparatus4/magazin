import Image from "next/image";
import { getTranslations } from "next-intl/server";
import { Link } from "@/i18n/navigation";
import { firstParagraph, type CmsProject } from "@/lib/cms/projects";

/**
 * A case-study card (§9.8 item 2). It reuses the product card's markup, so a
 * project grid and a product grid keep one visual rhythm without a second
 * stylesheet.
 *
 * Two honesty rules: the meta line is built only from fields that exist (an
 * empty placeholder is worse than a shorter line), and a project without a
 * cover renders the same "forma" placeholder a product without an image does
 * rather than a broken frame.
 */
export async function ProjectCard({ project }: { project: CmsProject }) {
  const t = await getTranslations("Projects");

  const meta = [project.client, project.location, project.year?.toString()]
    .filter((part): part is string => Boolean(part))
    .join(" · ");
  const blurb = firstParagraph(project.brief);
  const href = `/projects/${project.slug}`;

  return (
    <article className="product-card">
      <div className="product-card__media">
        <Link href={href} aria-label={t("view")}>
          {project.cover ? (
            <Image
              src={project.cover.cardUrl}
              alt={project.cover.alt || project.title}
              fill
              sizes="(max-width: 560px) 100vw, (max-width: 820px) 50vw, (max-width: 1180px) 33vw, 25vw"
            />
          ) : (
            <span className="product-card__placeholder" aria-hidden="true">
              forma
            </span>
          )}
        </Link>
      </div>

      <div className="product-card__info">
        {meta ? (
          <div className="product-card__meta">
            <span>{meta}</span>
          </div>
        ) : null}
        <h3 className="product-card__title">
          <Link href={href}>{project.title}</Link>
        </h3>
        {blurb ? <p className="product-card__blurb">{blurb}</p> : null}
        <div className="product-card__foot">
          <span className="product-card__availability">
            {project.services.length > 0 ? project.services.join(" · ") : t("caseStudy")}
          </span>
          {project.duration ? <span>{project.duration}</span> : null}
        </div>
      </div>
    </article>
  );
}
