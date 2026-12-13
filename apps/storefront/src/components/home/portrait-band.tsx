import { ArrowRight, ArrowUpRight, Check } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Reveal } from "@/components/motion/reveal";
import { Link } from "@/i18n/navigation";
import { COMMISSION_OPTIONS } from "@/lib/commissions/policy";

import { PortraitStage } from "./portrait-stage";

const POINTS = ["point1", "point2", "point3"] as const;
const STEPS = ["step1", "step2", "step3", "step4"] as const;

/**
 * The Portrait Studio band, ported from `legacy/src/components/PortraitStudio.tsx`
 * with the concept's own classes and stylesheet: copy column, glass chips on a
 * stage, the finish picker, and the four-step process strip beneath.
 *
 * Copy that was a claim in the concept is replaced by what the flow actually
 * does: the price line names the three sizes and delivery, not a `$189`; the
 * stage shows matte/satin (the two finishes the brief offers), not
 * porcelain/obsidian; and the process steps are the ones `/portrait-studio`
 * already documents.
 */
export async function PortraitBand() {
  const t = await getTranslations("Home.Portrait");
  const tPage = await getTranslations("PortraitPage");

  return (
    <section className="section portrait" id="portrait" aria-labelledby="portrait-title">
      <div className="container">
        <div className="portrait__top">
          <Reveal className="portrait__copy">
            <p className="section-label">{t("label")}</p>
            <h2 className="section-title portrait__title" id="portrait-title">
              {t.rich("title", { em: (chunks) => <em className="serif">{chunks}</em> })}
            </h2>
            <p className="section-copy portrait__intro">{t("copy")}</p>
            <ul className="portrait__points">
              {POINTS.map((point) => (
                <li key={point}>
                  <span className="portrait__point-icon">
                    <Check size={12} strokeWidth={2} aria-hidden="true" />
                  </span>
                  {t(point)}
                </li>
              ))}
            </ul>
            <div className="portrait__actions">
              <Link className="btn btn--dark btn--large" href="/portrait-studio/start">
                {t("cta")}
                <ArrowUpRight size={16} strokeWidth={1.7} className="btn__arrow" aria-hidden="true" />
              </Link>
              <Link className="btn btn--light btn--large" href="/portrait-studio#process">
                {t("ctaProcess")}
                <ArrowRight size={15} strokeWidth={1.7} aria-hidden="true" />
              </Link>
            </div>
            <p className="portrait__price">{t("priceLine")}</p>
          </Reveal>

          <Reveal className="portrait__stage-wrap" delay={120}>
            <PortraitStage
              sizes={[...COMMISSION_OPTIONS.size]}
              finishes={[...COMMISSION_OPTIONS.finish]}
              labels={{
                chipTop: t("chipTop"),
                chipBottom: t("chipBottom"),
                tagEyebrow: t("tagEyebrow"),
                tagNote: t("tagNote"),
                finish: t("finishLabel"),
                loading: tPage("previewLoading"),
                hint: tPage("previewHint"),
                canvas: tPage("previewCanvas"),
                finishNames: {
                  matte: tPage("finishMatte"),
                  satin: tPage("finishSatin"),
                },
              }}
            />
          </Reveal>
        </div>

        <div className="portrait__process" id="portrait-process">
          <Reveal className="portrait__process-head">
            <p className="section-label section-label--plain">{t("processLabel")}</p>
            <h3 className="portrait__process-title">
              {t.rich("processTitle", { em: (chunks) => <em className="serif">{chunks}</em> })}
            </h3>
            <p className="portrait__process-note">{t("processNote")}</p>
          </Reveal>

          <ol className="portrait__steps">
            {STEPS.map((step, index) => (
              <li key={step}>
                <Reveal delay={index * 80}>
                  <div className="portrait-step">
                    <span className="portrait-step__number">0{index + 1}</span>
                    <span className="portrait-step__line" aria-hidden="true" />
                    <h4>{tPage(`${step}Title`)}</h4>
                    <p>{tPage(`${step}Copy`)}</p>
                  </div>
                </Reveal>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
