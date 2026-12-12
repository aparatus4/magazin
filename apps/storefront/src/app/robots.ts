import type { MetadataRoute } from "next";
import { getSiteUrl, isSiteIndexable } from "@/lib/env";
import { buildRobots } from "@/lib/seo/robots";
import { routing } from "@/i18n/routing";

export default function robots(): MetadataRoute.Robots {
  const siteUrl = getSiteUrl();
  const privatePaths = routing.locales.flatMap((locale) => [
    `/${locale}/cart`,
    `/${locale}/checkout`,
    `/${locale}/account`,
    // A search term is unbounded thin content; the route also sends noindex.
    `/${locale}/search`,
  ]);

  // The crawl policy is a decision, not a constant: `SITE_INDEXABLE=true` is the
  // one launch step, and anything else keeps the site closed. The reasoning is in
  // `lib/seo/robots.ts`.
  return buildRobots({
    indexable: isSiteIndexable(),
    siteUrl,
    privatePaths,
  });
}
