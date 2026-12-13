import "server-only";

import type { Metadata } from "next";
import { getSiteUrl } from "@/lib/env";
import { buildPageMetadata } from "./metadata";

/**
 * The page's URL-bearing metadata, with the origin this deployment serves.
 *
 * Every `generateMetadata` site under `app/[locale]` spreads this instead of
 * hand-writing `alternates.canonical`, so a new page cannot emit a canonical
 * and forget `og:url` (F-05). The decision itself lives in the pure
 * `buildPageMetadata`, which is what `test/page-metadata.test.mjs` pins; this
 * module is only the seam that may read the environment.
 */
export function pageMetadata(
  input: Omit<Parameters<typeof buildPageMetadata>[0], "siteUrl">,
): Pick<Metadata, "alternates" | "openGraph"> {
  return buildPageMetadata({ ...input, siteUrl: getSiteUrl() });
}
