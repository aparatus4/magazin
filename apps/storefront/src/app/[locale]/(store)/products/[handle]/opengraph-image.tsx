import { getTranslations } from "next-intl/server";
import { mapStoreProduct } from "@/lib/medusa/mappers/product";
import {
  getProductByHandle,
  getRomaniaRegion,
} from "@/lib/medusa/queries/catalog";
import { ogCard, OG_CONTENT_TYPE, OG_IMAGE_SIZE } from "@/lib/seo/og-card";

/**
 * Per-product share card (§9.8 item 9).
 *
 * A product link should show the piece's own name, not the brand card — that is
 * the whole point of an `opengraph-image` per segment. The card carries no price:
 * the seeded RON values are provisional (decision 13), and a share image is a
 * particularly bad place to publish a number that may change.
 *
 * A missing product, a region read failure or a malformed metadata document all
 * fall back to the brand copy instead of answering a broken image: the page
 * itself is where a 404 belongs.
 */

export const alt = "3D Print Studio";

export const size = OG_IMAGE_SIZE;

export const contentType = OG_CONTENT_TYPE;

export default async function Image({
  params,
}: {
  params: Promise<{ locale: string; handle: string }>;
}) {
  const { locale, handle } = await params;

  const [footer, region] = await Promise.all([
    getTranslations({ locale, namespace: "Footer" }),
    getRomaniaRegion(),
  ]);

  const storeProduct = region
    ? await getProductByHandle(handle, region.id)
    : null;
  const product = storeProduct ? mapStoreProduct(storeProduct) : null;

  if (!product) {
    const home = await getTranslations({ locale, namespace: "Home" });
    return ogCard({
      eyebrow: home("Hero.eyebrow1"),
      title: home.raw("Hero.title1"),
      footnote: footer("blurb"),
    });
  }

  return ogCard({
    eyebrow: product.categoryName ?? "3D Print Studio",
    title: product.title,
    footnote: product.subtitle ?? footer("blurb"),
  });
}
