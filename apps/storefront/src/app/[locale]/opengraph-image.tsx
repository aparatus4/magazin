import { hasLocale } from "next-intl";
import { getTranslations } from "next-intl/server";
import { routing } from "@/i18n/routing";
import { ogCard, OG_CONTENT_TYPE, OG_IMAGE_SIZE } from "@/lib/seo/og-card";

/**
 * The site's own share card (§9.8 item 9).
 *
 * Every page without a card of its own inherits this one, so a shared link to
 * `/ro/about` shows the brand line rather than a bare URL. The copy comes from
 * the messages the page already renders — the hero's eyebrow and headline, and
 * the footer blurb — so the card cannot describe the studio differently from the
 * site.
 */

export const alt = "3D Print Studio";

export const size = OG_IMAGE_SIZE;

export const contentType = OG_CONTENT_TYPE;

export default async function Image({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const safeLocale = hasLocale(routing.locales, locale)
    ? locale
    : routing.defaultLocale;

  const home = await getTranslations({ locale: safeLocale, namespace: "Home" });
  const footer = await getTranslations({
    locale: safeLocale,
    namespace: "Footer",
  });

  return ogCard({
    eyebrow: home("Hero.eyebrow1"),
    // `raw` because the headline carries `<em>` for the serif-italic word: the
    // rich-text formatter refuses without an `em` renderer, and the card strips
    // the markup itself (`cardText`) instead of rendering JSX into an image.
    title: home.raw("Hero.title1"),
    footnote: footer("blurb"),
  });
}
