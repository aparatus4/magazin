import { connection } from "next/server";

import { formatRon } from "@/lib/currency/display";
import { mapStoreProducts } from "@/lib/medusa/mappers/product";
import { getRomaniaRegion, listProducts } from "@/lib/medusa/queries/catalog";
import { getOverallRating } from "@/lib/medusa/queries/reviews";
import { heroRating, type HeroRating } from "@/lib/reviews/hero-rating";

import { HeroSlider, type HeroFeature } from "./hero-slider";

/**
 * Loads the one real product the hero's objects slide may name, and the
 * studio's published rating when there is one, then hands plain DTOs to the
 * client island (PLAN.md §9.10 VF-3, VF-5).
 *
 * The slide must never quote a number Medusa did not supply — the concept's
 * `$86` is a demo claim — so this read is what makes the spec card honest, and
 * a catalogue failure simply leaves the card without a price.
 *
 * The rating is the same rule: `heroRating` answers `null` for an empty
 * aggregate, so a hero with no published reviews renders its delivery-and-VAT
 * copy instead of a star row, and the row turns on by data alone the day the
 * first review is published (§9.2, D-85).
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

  // `getOverallRating` answers the empty summary for an unreachable API, so a
  // Medusa outage degrades to the copy rather than to an error.
  const rating: HeroRating | null = heroRating(await getOverallRating(), locale);

  return <HeroSlider feature={feature} rating={rating} />;
}
