"use client";

import { ArrowUpRight, Layers3 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState, type ComponentType } from "react";

import { Link } from "@/i18n/navigation";
import type { FinishMaterial } from "@/lib/visual/finish-materials";

type CanvasProps = {
  finish: FinishMaterial;
  labels: { loading: string; hint: string; canvas: string };
};

/**
 * Materials & finishes, ported from `legacy/src/components/Materials.tsx` with
 * the concept's classes and stylesheet: a live finish study on the left, the
 * swatch list, the surface/roughness/character specs and the actions on the
 * right.
 *
 * The studies are the six the concept tuned; the swatch names and their
 * descriptions are the concept's, because they describe the *render* rather
 * than a printed object. The band says so, and the samples line is not ported —
 * it promised free shipping to a country the studio is not in.
 */
export function MaterialsBand({ finishes }: { finishes: FinishMaterial[] }) {
  const t = useTranslations("Home.Materials");
  const [activeKey, setActiveKey] = useState(finishes[3]?.key ?? finishes[0]?.key ?? "sage");
  const [Canvas, setCanvas] = useState<ComponentType<CanvasProps> | null>(null);

  useEffect(() => {
    let alive = true;
    void import("@/components/product/finish-viewer-canvas").then((module) => {
      if (alive) setCanvas(() => module.FinishViewerCanvas);
    });
    return () => {
      alive = false;
    };
  }, []);

  const finish = finishes.find((entry) => entry.key === activeKey) ?? finishes[0];
  if (!finish) return null;
  const index = finishes.indexOf(finish);
  const surface = finish.metalness > 0.5 ? t("surfaceReflective") : t("surfaceSoft");

  return (
    <section className="section materials" id="materials" aria-labelledby="materials-title">
      <div className="container">
        <div className="section-intro materials__intro">
          <div>
            <p className="section-label">{t("label")}</p>
            <h2 className="section-title" id="materials-title">
              {t.rich("title", { em: (chunks) => <em className="serif">{chunks}</em> })}
            </h2>
          </div>
          <div className="section-intro__aside">
            <p className="section-copy">{t("copy")}</p>
          </div>
        </div>

        <div className="materials__panel">
          <div className="materials__stage" style={{ backgroundColor: finish.swatch }}>
            <div className="materials__stage-glow" aria-hidden="true" />
            {Canvas ? (
              <Canvas
                finish={finish}
                labels={{
                  loading: t("loading"),
                  hint: t("hint"),
                  canvas: t("canvas"),
                }}
              />
            ) : null}
            <div className="materials__stage-top">
              <span className="pill">
                <span className="live-dot" aria-hidden="true" />
                {t("livePill")}
              </span>
              <span className="materials__swatch-index">
                {String(index + 1).padStart(2, "0")} / {String(finishes.length).padStart(2, "0")}
              </span>
            </div>
            <div className="materials__stage-caption">
              <span className="eyebrow">{t("captionEyebrow")}</span>
              <strong>{finish.label}</strong>
              <span>{t(`notes.${finish.key}`)}</span>
            </div>
          </div>

          <div className="materials__copy">
            <div className="materials__copy-head">
              <span className="materials__copy-icon">
                <Layers3 size={18} strokeWidth={1.5} aria-hidden="true" />
              </span>
              <p>{t(`descriptions.${finish.key}`)}</p>
            </div>

            <div className="materials__swatches" role="group" aria-label={t("chooseLabel")}>
              {finishes.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  className={`material-swatch ${option.key === finish.key ? "is-active" : ""}`}
                  aria-pressed={option.key === finish.key}
                  onClick={() => setActiveKey(option.key)}
                >
                  <span className="material-swatch__chip" style={{ background: option.swatch }} />
                  <span className="material-swatch__text">
                    <strong>{option.label}</strong>
                    <span>{t(`notes.${option.key}`)}</span>
                  </span>
                </button>
              ))}
            </div>

            <div className="materials__specs">
              <div>
                <span>{t("specSurface")}</span>
                <strong>{surface}</strong>
              </div>
              <div>
                <span>{t("specRoughness")}</span>
                <strong>{finish.roughness.toFixed(2)}</strong>
              </div>
              <div>
                <span>{t("specCharacter")}</span>
                <strong>{finish.metalness > 0.5 ? t("characterReflective") : t("characterSoft")}</strong>
              </div>
            </div>

            <div className="materials__actions">
              <Link className="btn btn--dark" href="/materials">
                {t("cta")}
                <ArrowUpRight size={15} strokeWidth={1.7} aria-hidden="true" />
              </Link>
              <span className="materials__note">{t("note")}</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
