import { Suspense } from "react";
import { CustomFeature } from "@/components/home/custom-feature";
import { DisciplineIndex } from "@/components/home/discipline-index";
import { HeroSlider } from "@/components/home/hero-slider";
import { NewsletterBand } from "@/components/home/newsletter-band";
import { PortraitFeature } from "@/components/home/portrait-feature";
import { ProjectsSection } from "@/components/home/projects-section";
import { ProofBands } from "@/components/home/proof-bands";
import { StudioPicks } from "@/components/home/studio-picks";
import { TrustStrip } from "@/components/home/trust-strip";
import {
  DisciplinesFallback,
  PicksFallback,
} from "@/components/ui/fallbacks";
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
    <>
      <HeroSlider />
      <TrustStrip />
      <PortraitFeature />
      <Suspense fallback={<PicksFallback />}>
        <StudioPicks locale={locale} />
      </Suspense>
      <Suspense fallback={<DisciplinesFallback />}>
        <DisciplineIndex />
      </Suspense>
      <CustomFeature />
      <ProjectsSection locale={locale} />
      <ProofBands />
      <NewsletterBand enabled={newsletterEnabled} />
    </>
  );
}
