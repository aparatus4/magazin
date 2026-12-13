import type { MetadataRoute } from "next";

/**
 * robots.txt as a decision, not a constant (§8.4, §9.9).
 *
 * The shop that is deployed today is not the shop that launches: every product
 * is `data_status: provisional`, the pages say orders open at launch, and the
 * prices on them are placeholders the owner will replace. A crawl in that state
 * is expensive in the only currency that matters — Google keeps the snippet it
 * indexed, and a provisional price stays visible in a result card long after the
 * page changed.
 *
 * So indexing is an explicit switch and the default is off. `SITE_INDEXABLE=true`
 * is the one launch step that turns the whole site crawlable; anything else —
 * unset, `1`, `yes`, a typo — keeps it closed, because forgetting to set a
 * variable must not be the thing that publishes a half-finished shop.
 *
 * Pure on purpose: the order route in `app/robots.ts` supplies the flag and the
 * site URL, and `node --test` pins both shapes without a Next server.
 */

export interface RobotsPolicyInput {
  /** True only when the deployment has been declared launchable. */
  indexable: boolean
  /** The origin the sitemap and `Host` line name. */
  siteUrl: string
  /** Locale-scoped paths that must never be crawled (cart, checkout, account). */
  privatePaths: readonly string[]
}

export function buildRobots(input: RobotsPolicyInput): MetadataRoute.Robots {
  if (!input.indexable) {
    // `Disallow: /` and no `Sitemap:` line. Advertising the sitemap while
    // refusing the crawl is a contradiction Google resolves in the worst way —
    // it fetches the listed URLs anyway and indexes what answers.
    return {
      rules: {
        userAgent: "*",
        disallow: "/",
      },
    }
  }

  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/api/", ...input.privatePaths],
    },
    sitemap: `${input.siteUrl}/sitemap.xml`,
    host: input.siteUrl,
  }
}
