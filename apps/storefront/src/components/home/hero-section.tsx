import { connection } from "next/server";

import { formatRon } from "@/lib/currency/display";
import { mapStoreProducts } from "@/lib/medusa/mappers/product";
import { getRomaniaRegion, listProducts } from "@/lib/medusa/queries/catalog";

import { HeroSlider, type HeroFeature } from "./hero-slider";

/**
 * Loads the one real product the hero's objects slide may name, then hands a
 * plain DTO to the client island (PLAN.md §9.10 VF-3).
 *
 * The slide must never quote a number Medusa did not supply — the concept's
 * `$86` is a demo claim — so this read is what makes the spec card honest, and
 * a catalogue failure simply leaves the card without a price.
 */
export async function HeroSection({ locale }: { locale: string }) {
  await connection();

  let feature: HeroFeature | null = null;

  try {
    const region = await getRomaniaRegion();
    if (region) {
      const response = await listProducts({ regionId: region.id, limit: 4 });
      const product = mapStoreProducts(response.products).find(
        (candidate) => candidate.priceMinor !== null,
      );
      if (product) {
        feature = {
          title: product.title,
          detail: null,
          price: formatRon(product.priceMinor, locale),
          href: `/products/${product.handle}`,
          swatches: [],
        };
      }
    }
  } catch (cause) {
    console.error("[storefront] Hero product read failed; the spec card stays price-free.", cause);
  }

  return <HeroSlider feature={feature} />;
}
