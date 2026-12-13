import { ShopGridFallback } from "@/components/ui/fallbacks";

/**
 * Instant shell for the collection index and its detail routes.
 */
export default function CollectionsLoading() {
  return (
    <section className="section" aria-busy="true">
      <div className="container">
        <ShopGridFallback />
      </div>
    </section>
  );
}
