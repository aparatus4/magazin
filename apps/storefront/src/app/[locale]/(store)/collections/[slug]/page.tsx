import type { Metadata } from "next";
import { notFound, unstable_rethrow } from "next/navigation";
import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { CollectionResults } from "@/components/shop/collection-results";
import { ShopGridFallback } from "@/components/ui/fallbacks";
import { Breadcrumbs } from "@/components/ui/breadcrumbs";
import { PageHero } from "@/components/ui/page-hero";
import { getCollectionByHandle } from "@/lib/medusa/queries/catalog";

function collectionIntro(metadata: unknown): string | undefined {
  if (!metadata || typeof metadata !== "object") return undefined;
  const description = (metadata as Record<string, unknown>).description;
  return typeof description === "string" && description.trim()
    ? description.trim()
    : undefined;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}): Promise<Metadata> {
  const { locale, slug } = await params;

  try {
    const collection = await getCollectionByHandle(slug);
    if (!collection) notFound();

    return {
      title: collection.title,
      description: collectionIntro(collection.metadata),
      alternates: {
        canonical: `/${locale}/collections/${slug}`,
        languages: {
          ro: `/ro/collections/${slug}`,
          en: `/en/collections/${slug}`,
        },
      },
    };
  } catch (error) {
    unstable_rethrow(error);
    return {};
  }
}

export default function CollectionPage({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  return (
    <Suspense fallback={<ShopGridFallback />}>
      <CollectionRoute params={params} />
    </Suspense>
  );
}

/**
 * `slug` is not known at build time, so the params promise is awaited inside the
 * Suspense boundary and the route keeps a static shell.
 */
async function CollectionRoute({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { locale, slug } = await params;
  const t = await getTranslations("Collections");
  const tNav = await getTranslations("Nav");
  const tCommon = await getTranslations("Common");
  const collection = await getCollectionByHandle(slug);

  if (!collection) notFound();

  return (
    <>
      <div className="container">
        <Breadcrumbs
          locale={locale}
          label={tCommon("breadcrumb")}
          items={[
            { name: tNav("home"), href: "/" },
            { name: t("label"), href: "/collections" },
            { name: collection.title, href: `/collections/${slug}` },
          ]}
        />
      </div>

      <PageHero
        label={t("label")}
        title={collection.title}
        intro={collectionIntro(collection.metadata)}
      />

      <section className="section section--flush">
        <div className="container">
          <CollectionResults locale={locale} handle={slug} />
        </div>
      </section>
    </>
  );
}
