import { getTranslations } from "next-intl/server";
import { getProjectBySlug } from "@/lib/cms/client";
import { firstParagraph } from "@/lib/cms/projects";
import { ogCard, OG_CONTENT_TYPE, OG_IMAGE_SIZE } from "@/lib/seo/og-card";

/**
 * Per-project share card (§9.8 item 9).
 *
 * Reads through the same tagged cached client the page uses, so a card cannot
 * describe a case study the page no longer shows. An unpublished, missing or
 * untranslated document falls back to the brand copy — the detail page owns the
 * 404 and the "published in English for now" note (D-61); a share image has no
 * way to say either.
 */

export const alt = "3D Print Studio case study";

export const size = OG_IMAGE_SIZE;

export const contentType = OG_CONTENT_TYPE;

export default async function Image({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { locale, slug } = await params;

  const [projects, footer, home] = await Promise.all([
    getTranslations({ locale, namespace: "Projects" }),
    getTranslations({ locale, namespace: "Footer" }),
    getTranslations({ locale, namespace: "Home" }),
  ]);

  const project = await getProjectBySlug(locale, slug);

  if (!project) {
    return ogCard({
      eyebrow: home("Hero.eyebrow1"),
      title: home.raw("Hero.title1"),
      footnote: footer("blurb"),
    });
  }

  const summary = firstParagraph(project.brief);

  return ogCard({
    eyebrow: projects("caseStudy"),
    title: project.title,
    footnote: summary || footer("blurb"),
  });
}
