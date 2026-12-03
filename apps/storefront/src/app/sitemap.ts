import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { getSiteUrl } from "@/lib/env";
import { routing } from "@/i18n/routing";
import { CATEGORY_HANDLES } from "@/lib/catalog/categories";
import {
  getRomaniaRegion,
  listCollections,
  listEligibleLeafCategories,
  listProducts,
  listTopLevelCategories,
} from "@/lib/medusa/queries/catalog";
import { listProjects } from "@/lib/cms/client";

const STATIC_PATHS = [
  { path: "", changeFrequency: "weekly", priority: 1 },
  { path: "/shop", changeFrequency: "daily", priority: 0.9 },
  { path: "/collections", changeFrequency: "weekly", priority: 0.7 },
  { path: "/portrait-studio", changeFrequency: "monthly", priority: 0.8 },
  { path: "/custom-printing", changeFrequency: "monthly", priority: 0.8 },
  { path: "/projects", changeFrequency: "monthly", priority: 0.6 },
  { path: "/materials", changeFrequency: "monthly", priority: 0.6 },
  { path: "/reviews", changeFrequency: "monthly", priority: 0.5 },
  { path: "/about", changeFrequency: "monthly", priority: 0.5 },
] as const satisfies ReadonlyArray<{
  path: string;
  changeFrequency: MetadataRoute.Sitemap[number]["changeFrequency"];
  priority: number;
}>;

function localizedEntries(
  siteUrl: string,
  path: string,
  options: {
    changeFrequency: MetadataRoute.Sitemap[number]["changeFrequency"];
    priority: number;
    lastModified?: Date;
  },
): MetadataRoute.Sitemap {
  return routing.locales.map((locale) => ({
    url: `${siteUrl}/${locale}${path}`,
    lastModified: options.lastModified,
    changeFrequency: options.changeFrequency,
    priority: options.priority,
    alternates: {
      languages: Object.fromEntries(
        routing.locales.map((alternate) => [
          alternate,
          `${siteUrl}/${alternate}${path}`,
        ]),
      ),
    },
  }));
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // Catalogue reads happen per request so new products and categories are
  // discoverable without a redeploy.
  await connection();

  const siteUrl = getSiteUrl();
  const entries: MetadataRoute.Sitemap = STATIC_PATHS.flatMap((item) =>
    localizedEntries(siteUrl, item.path, {
      changeFrequency: item.changeFrequency,
      priority: item.priority,
    }),
  );

  try {
    const categories = await listTopLevelCategories();
    const handles = categories.length
      ? categories.map((category) => category.handle)
      : [...CATEGORY_HANDLES];

    for (const handle of handles) {
      entries.push(
        ...localizedEntries(siteUrl, `/shop/${handle}`, {
          changeFrequency: "weekly",
          priority: 0.7,
        }),
      );
    }
  } catch (cause) {
    console.error("[storefront] Sitemap categories unavailable.", cause);
  }

  // Leaf categories are published only when they clear the assortment and copy
  // rule, so a thin subcategory never reaches a crawler (PLAN.md §9.5).
  try {
    const leaves = await listEligibleLeafCategories();

    for (const leaf of leaves) {
      entries.push(
        ...localizedEntries(siteUrl, `/shop/${leaf.parentHandle}/${leaf.handle}`, {
          changeFrequency: "weekly",
          priority: 0.6,
        }),
      );
    }
  } catch (cause) {
    console.error("[storefront] Sitemap subcategories unavailable.", cause);
  }

  try {
    const collections = await listCollections();

    for (const collection of collections) {
      if (!collection.handle) continue;

      entries.push(
        ...localizedEntries(siteUrl, `/collections/${collection.handle}`, {
          changeFrequency: "weekly",
          priority: 0.7,
        }),
      );
    }
  } catch (cause) {
    console.error("[storefront] Sitemap collections unavailable.", cause);
  }

  try {
    const region = await getRomaniaRegion();
    if (region) {
      const { products } = await listProducts({
        regionId: region.id,
        limit: 200,
      });

      for (const product of products) {
        const lastModified = product.updated_at
          ? new Date(product.updated_at)
          : undefined;

        entries.push(
          ...localizedEntries(siteUrl, `/products/${product.handle}`, {
            changeFrequency: "weekly",
            priority: 0.8,
            lastModified,
          }),
        );
      }
    }
  } catch (cause) {
    console.error("[storefront] Sitemap products unavailable.", cause);
  }

  // Published case studies (§9.8 item 2). A project the CMS has not published
  // is not in the list, so a draft never reaches a crawler. `lastModified` comes
  // from the CMS document, which is the moment the copy actually changed.
  try {
    const projects = await listProjects(routing.defaultLocale);

    for (const project of projects) {
      /**
       * `updatedAt` comes off the wire as free text. An unparseable value must
       * drop one entry's date, not the whole sitemap: the serializer calls
       * `toISOString()`, which throws on an Invalid Date and would take every
       * product and category URL down with it.
       */
      const lastModified = project.updatedAt ? new Date(project.updatedAt) : null;
      const validLastModified =
        lastModified && !Number.isNaN(lastModified.getTime()) ? lastModified : undefined;

      entries.push(
        ...localizedEntries(siteUrl, `/projects/${project.slug}`, {
          changeFrequency: "monthly",
          priority: 0.6,
          lastModified: validLastModified,
        }),
      );
    }
  } catch (cause) {
    console.error("[storefront] Sitemap projects unavailable.", cause);
  }

  return entries;
}
