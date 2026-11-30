import { Suspense } from "react";
import { CustomFeature } from "@/components/home/custom-feature";
import { DisciplineIndex } from "@/components/home/discipline-index";
import { HeroSlider } from "@/components/home/hero-slider";
import { PortraitFeature } from "@/components/home/portrait-feature";
import { ProjectsSection } from "@/components/home/projects-section";
import { ProofBands } from "@/components/home/proof-bands";
import { StudioPicks } from "@/components/home/studio-picks";
import { TrustStrip } from "@/components/home/trust-strip";
import {
  DisciplinesFallback,
  PicksFallback,
} from "@/components/ui/fallbacks";

export default async function HomePage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;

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
      <ProjectsSection />
      <ProofBands />
    </>
  );
}
