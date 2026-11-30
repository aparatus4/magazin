import type { MetadataRoute } from "next";
import { getSiteUrl } from "@/lib/env";
import { routing } from "@/i18n/routing";

export default function robots(): MetadataRoute.Robots {
  const siteUrl = getSiteUrl();
  const privatePaths = routing.locales.flatMap((locale) => [
    `/${locale}/cart`,
    `/${locale}/checkout`,
    `/${locale}/account`,
  ]);

  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/api/", ...privatePaths],
    },
    sitemap: `${siteUrl}/sitemap.xml`,
    host: siteUrl,
  };
}
