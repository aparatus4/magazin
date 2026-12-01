import type { Metadata } from "next";
import { Suspense } from "react";
import { getTranslations } from "next-intl/server";
import { CollectionsIndex } from "@/components/shop/collections-index";
import { ShopGridFallback } from "@/components/ui/fallbacks";
import { PageHero } from "@/components/ui/page-hero";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Collections" });

  return {
    title: t("label"),
    description: t("metaDescription"),
    alternates: {
      canonical: `/${locale}/collections`,
      languages: { ro: "/ro/collections", en: "/en/collections" },
    },
  };
}

export default async function CollectionsPage() {
  const t = await getTranslations("Collections");

  return (
    <>
      <PageHero
        label={t("label")}
        title={t.rich("title", {
          em: (chunks) => <em className="serif">{chunks}</em>,
        })}
        intro={t("copy")}
      />

      <section className="section section--flush">
        <div className="container">
          <Suspense fallback={<ShopGridFallback />}>
            <CollectionsIndex />
          </Suspense>
        </div>
      </section>
    </>
  );
}
