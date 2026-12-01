import { ShopBrowseFallback } from "@/components/ui/fallbacks";

/**
 * Catalogue loading UI for `/shop` and its category/leaf children.
 *
 * Only the catalogue segment gets a route-level `loading.tsx`: it is public,
 * cacheable, and has nothing request-scoped to wait for. Account, cart, and
 * checkout deliberately have none — a segment-level Suspense boundary turns
 * their real `307`/`404` answers into a `200` shell.
 */
export default function ShopLoading() {
  return (
    <section className="section" aria-busy="true">
      <div className="container">
        <ShopBrowseFallback />
      </div>
    </section>
  );
}
