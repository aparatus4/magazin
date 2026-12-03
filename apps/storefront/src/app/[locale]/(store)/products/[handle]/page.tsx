import type { Metadata } from "next";
import { notFound, unstable_rethrow } from "next/navigation";
import { Suspense } from "react";
import { ProductDetail } from "@/components/product/product-detail";
import { ProductDetailFallback } from "@/components/ui/fallbacks";
import { mapStoreProduct } from "@/lib/medusa/mappers/product";
import {
  getProductByHandle,
  getRomaniaRegion,
} from "@/lib/medusa/queries/catalog";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; handle: string }>;
}): Promise<Metadata> {
  const { locale, handle } = await params;

  try {
    const region = await getRomaniaRegion();
    if (!region) return {};

    const storeProduct = await getProductByHandle(handle, region.id);
    if (!storeProduct) notFound();

    const product = mapStoreProduct(storeProduct);
    if (!product) return {};

    return {
      title: product.meta.seo?.title ?? product.title,
      description:
        product.meta.seo?.description ?? product.subtitle ?? undefined,
      alternates: {
        canonical: `/${locale}/products/${handle}`,
        languages: {
          ro: `/ro/products/${handle}`,
          en: `/en/products/${handle}`,
        },
      },
    };
  } catch (error) {
    unstable_rethrow(error);
    return {};
  }
}

export default function ProductPage({
  params,
}: {
  params: Promise<{ locale: string; handle: string }>;
}) {
  return (
    <Suspense fallback={<ProductDetailFallback />}>
      <ProductRoute params={params} />
    </Suspense>
  );
}

/**
 * `handle` is not known at build time, so the params promise is awaited inside
 * the Suspense boundary and the route keeps a static shell.
 */
async function ProductRoute({
  params,
}: {
  params: Promise<{ locale: string; handle: string }>;
}) {
  const { locale, handle } = await params;

  return <ProductDetail locale={locale} handle={handle} />;
}
