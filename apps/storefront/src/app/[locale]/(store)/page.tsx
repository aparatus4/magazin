import { Suspense } from "react";
import { CustomBand } from "@/components/home/custom-band";
import { DisciplineIndex } from "@/components/home/discipline-index";
import { HeroSection } from "@/components/home/hero-section";
import { HeroSlider } from "@/components/home/hero-slider";
import { NewsletterBand } from "@/components/home/newsletter-band";
import { PortraitBand } from "@/components/home/portrait-band";
import { ProjectsSection } from "@/components/home/projects-section";
import { MaterialsBand } from "@/components/home/materials-band";
import { MATERIAL_STUDIES } from "@/lib/visual/finish-materials";
import { CollectionSection } from "@/components/home/collection-section";
import { TrustStrip } from "@/components/home/trust-strip";
import { Reveal } from "@/components/motion/reveal";
import { DisciplinesFallback, PicksFallback } from "@/components/ui/fallbacks";
import { getNewsletterConfig } from "@/lib/env";

export default async function HomePage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;

  // Without a configured Resend audience the band renders its copy-only state
  // and collects nothing; the form must not exist just to swallow addresses.
  const newsletterEnabled = getNewsletterConfig() !== null;

  return (
    <div className="home">
      {/*
        The hero's spec card names one real product, so its data read is a
        request-time segment. The fallback is the same hero without a price:
        the poster and the copy paint immediately, and the card fills in when
        Medusa answers or stays price-free if it does not.
      */}
      <Suspense fallback={<HeroSlider feature={null} rating={null} />}>
        <HeroSection locale={locale} />
      </Suspense>

      <Reveal>
        <TrustStrip />
      </Reveal>

      <PortraitBand />

      <Suspense fallback={<PicksFallback />}>
        <CollectionSection locale={locale} />
      </Suspense>

      <Suspense fallback={<DisciplinesFallback />}>
        <DisciplineIndex />
      </Suspense>

      <CustomBand />

      <Reveal>
        <ProjectsSection locale={locale} />
      </Reveal>

      <MaterialsBand finishes={MATERIAL_STUDIES} />

      <Reveal>
        <NewsletterBand enabled={newsletterEnabled} />
      </Reveal>
    </div>
  );
}
