import { ProductDetailFallback } from "@/components/ui/fallbacks";

/**
 * Instant shell while a product page resolves its handle. The product segment
 * is public and cacheable; the skeleton mirrors the gallery/detail split so the
 * layout does not jump when the record arrives.
 */
export default function ProductLoading() {
  return <ProductDetailFallback />;
}
