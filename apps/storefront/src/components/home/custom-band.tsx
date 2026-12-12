import { ArrowUpRight, Check, FileUp, UploadCloud } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Reveal } from "@/components/motion/reveal";
import { Link } from "@/i18n/navigation";
import { DISCIPLINE_VISUALS } from "@/lib/visual/discipline-visuals";

import { PrinterStage } from "./printer-stage";

const POINTS = ["point1", "point2", "point3"] as const;
const SERVICES = [
  { key: "design", icon: "art" },
  { key: "batch", icon: "prototypes" },
  { key: "finish", icon: "personalised" },
] as const;

/**
 * The custom-print band, ported from `legacy/src/components/CustomBureau.tsx`
 * with its own classes and stylesheet.
 *
 * The concept's drop-zone accepted a file into client state and promised a
 * quote "within a day"; the storefront's quote flow is a real route that signs
 * the customer in, uploads through a private bucket and returns a price. So the
 * same-looking tile is a link to that flow rather than an uploader that goes
 * nowhere, and the stage's fake telemetry ("live build · 62% · 4h 20m") is
 * replaced by the study's own settings.
 */
export async function CustomBand() {
  const t = await getTranslations("Home.Custom");
  const tBand = await getTranslations("Home.CustomBand");

  return (
    <section className="section custom" id="custom" aria-labelledby="custom-title">
      <div className="container">
        <Reveal>
          <div className="custom-panel grain">
            <div className="custom-panel__copy">
              <p className="section-label section-label--plain custom-panel__label">
                {tBand("label")}
              </p>
              <h2 className="custom-panel__title" id="custom-title">
                {t.rich("title", { em: (chunks) => <em className="serif">{chunks}</em> })}
              </h2>
              <p className="custom-panel__intro">{t("copy")}</p>

              <ul className="custom-panel__points">
                {POINTS.map((point) => (
                  <li key={point}>
                    <span className="custom-panel__check">
                      <Check size={11} strokeWidth={2.2} aria-hidden="true" />
                    </span>
                    {tBand(point)}
                  </li>
                ))}
              </ul>

              <Link className="custom-upload" href="/custom-printing/quote">
                <span className="custom-upload__button">
                  <span className="custom-upload__icon">
                    <UploadCloud size={19} strokeWidth={1.6} aria-hidden="true" />
                  </span>
                  <span className="custom-upload__text">
                    <strong>{tBand("uploadTitle")}</strong>
                    <span>{tBand("uploadNote")}</span>
                  </span>
                  <span className="custom-upload__arrow">
                    <ArrowUpRight size={16} strokeWidth={1.7} aria-hidden="true" />
                  </span>
                </span>
              </Link>

              <div className="custom-panel__actions">
                <Link className="btn btn--light btn--large" href="/custom-printing/quote">
                  {tBand("cta")}
                  <ArrowUpRight size={16} strokeWidth={1.7} aria-hidden="true" />
                </Link>
                <span className="custom-panel__secure">{tBand("secure")}</span>
              </div>
            </div>

            <div className="custom-panel__stage">
              <div className="custom-stage">
                <div className="custom-stage__bar">
                  <span className="custom-stage__live">
                    <span className="live-dot" aria-hidden="true" />
                    {tBand("stageLabel")}
                  </span>
                  <span className="custom-stage__spec">{tBand("stageSpec")}</span>
                </div>
                <PrinterStage label={tBand("stageCanvas")} />
                <div className="custom-stage__foot">
                  <div className="custom-stage__foot-item">
                    <span>{tBand("layerLabel")}</span>
                    <strong>0.12 mm</strong>
                  </div>
                  <div className="custom-stage__foot-item">
                    <span>{tBand("materialLabel")}</span>
                    <strong>PLA</strong>
                  </div>
                  <div className="custom-stage__foot-item">
                    <span>{tBand("processLabel")}</span>
                    <strong>FDM</strong>
                  </div>
                </div>
                <span className="custom-stage__note">{tBand("stageNote")}</span>
              </div>
              <p className="custom-panel__stage-note">
                <FileUp size={14} strokeWidth={1.5} aria-hidden="true" />
                {tBand("engineerNote")}
              </p>
            </div>
          </div>
        </Reveal>

        <div className="custom-services">
          <Reveal className="custom-services__head">
            <p className="section-label">{tBand("servicesLabel")}</p>
            <h3 className="custom-services__title">
              {t.rich("servicesTitle", { em: (chunks) => <em className="serif">{chunks}</em> })}
            </h3>
          </Reveal>
          <div className="custom-services__grid">
            {SERVICES.map((service, index) => {
              const Icon = DISCIPLINE_VISUALS[service.icon]?.icon;
              return (
                <Reveal key={service.key} delay={(index % 3) * 60}>
                  <div className="service-item">
                    <div className="service-item__top">
                      <span className="service-item__icon">
                        {Icon ? <Icon size={18} strokeWidth={1.5} aria-hidden="true" /> : null}
                      </span>
                      <span className="service-item__number">0{index + 1}</span>
                    </div>
                    <h4>{tBand(`services.${service.key}.title`)}</h4>
                    <p>{tBand(`services.${service.key}.copy`)}</p>
                  </div>
                </Reveal>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
