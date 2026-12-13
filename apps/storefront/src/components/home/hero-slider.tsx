"use client";

import {
  ArrowRight,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Sparkles,
  Star,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { Link } from "@/i18n/navigation";
import type { HeroRating } from "@/lib/reviews/hero-rating";
import { DISCIPLINE_VISUALS } from "@/lib/visual/discipline-visuals";
import { Hero3D } from "./hero-3d";
import type { HeroVariant } from "./hero-scene";

export interface HeroFeature {
  title: string;
  detail: string | null;
  /** Formatted RON price, or null when the slide must not quote one. */
  price: string | null;
  href: string;
  swatches: string[];
}

const SLIDES = [
  {
    id: "portrait",
    msg: "1",
    variant: "portrait" as HeroVariant,
    href: "/portrait-studio",
    secondaryHref: "/portrait-studio#process",
    icon: "personalised",
  },
  {
    id: "objects",
    msg: "2",
    variant: "vase" as HeroVariant,
    href: "/shop",
    secondaryHref: "/shop",
    icon: "home",
  },
  {
    id: "custom",
    msg: "3",
    variant: "printer" as HeroVariant,
    href: "/custom-printing",
    secondaryHref: "/custom-printing/quote",
    icon: "prototypes",
  },
] as const;

const SLIDE_DURATION = 9000;

/**
 * The hero, ported mark-up for mark-up from `legacy/src/components/Hero.tsx`
 * and styled by that component's own stylesheet, appended verbatim to
 * `globals.css`.
 *
 * The previous version kept the concept's *idea* and re-invented its structure,
 * which is why it read as a different design. This one keeps the structure —
 * slide backgrounds, aurora, content, visual, product card, footer, dots with
 * progress tracks, counter, scroll cue — so the concept's CSS applies unchanged.
 * Only the data differs, and it differs honestly: the objects slide names a real
 * product with a real RON price, the portrait slide quotes no price (still §3
 * decision 2), and the concept's "4.9 from 2,480 reviews" line is not ported
 * because it was never true.
 *
 * The proof row keeps the concept's *shape* without its number: when
 * `HeroSection` hands over a published aggregate, the row renders the star row
 * and the real count; with no published reviews it renders nothing but the
 * delivery-and-VAT copy it renders today (§9.2, §9.10 VF-5, D-85).
 */
export function HeroSlider({
  feature,
  rating,
}: {
  feature: HeroFeature | null;
  rating: HeroRating | null;
}) {
  const t = useTranslations("Home.Hero");
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [autoAdvance, setAutoAdvance] = useState(false);
  const progressRef = useRef(0);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduceMotion(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  // The hero only advances itself where it is one screen: at 1040 px and up it
  // is the concept's two-column layout, and the next slide is a swap under the
  // same heading. Below that it is a stacked column taller than the phone, so
  // advancing it replaces the copy the visitor is reading mid-sentence — and
  // each swap repaints a 420 px image on a link the page is still loading,
  // which is what turned a 3.0 s first paint into a 16 s LCP (§9.10 VF-9).
  // Arrows, dots and drag still move it at every width.
  useEffect(() => {
    const media = window.matchMedia("(min-width: 1040px)");
    const update = () => setAutoAdvance(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const canAutoplay = !reduceMotion && !paused && !inspecting && autoAdvance;

  useEffect(() => {
    if (!canAutoplay) return;
    let last = performance.now();
    const interval = window.setInterval(() => {
      const now = performance.now();
      progressRef.current += (now - last) / SLIDE_DURATION;
      last = now;
      if (progressRef.current >= 1) {
        progressRef.current = 0;
        setProgress(0);
        setIndex((current) => (current + 1) % SLIDES.length);
      } else {
        setProgress(progressRef.current);
      }
    }, 180);
    return () => window.clearInterval(interval);
  }, [canAutoplay, index]);

  const slide = SLIDES[index];
  const goToSlide = (next: number) => {
    progressRef.current = 0;
    setProgress(0);
    setIndex((next + SLIDES.length) % SLIDES.length);
  };

  const Icon = DISCIPLINE_VISUALS[slide.icon]?.icon;

  // The poster is what a visitor sees while the study loads, and what stays if
  // their browser never gets a WebGL context. It must belong to the slide.
  // A transparent frame of the study, not a photograph: the concept's stage has
  // no card behind the object, and a JPEG poster would put one back.
  const poster = {
    portrait: "/turntables/portrait/00.webp",
    objects: "/renders/mobius-vase.jpg",
    custom: "/renders/echo-house.jpg",
  }[slide.id];

  const product =
    slide.id === "objects" && feature
      ? {
          tag: t("specTag2"),
          title: feature.title,
          detail: feature.detail ?? t("specDetail2"),
          price: feature.price,
          swatches: feature.swatches,
          href: feature.href,
        }
      : {
          tag: t(`specTag${slide.msg}`),
          title: t(`specTitle${slide.msg}`),
          detail: t(`specDetail${slide.msg}`),
          price: null,
          swatches: [] as string[],
          href: slide.href,
        };

  return (
    <section
      className={`hero grain hero--${slide.id}`}
      aria-label={t("carouselLabel")}
      aria-roledescription="carousel"
    >
      <div className="hero__backgrounds" aria-hidden="true">
        <div className="hero__bg hero__bg--portrait" />
        <div className="hero__bg hero__bg--objects" />
        <div className="hero__bg hero__bg--custom" />
      </div>
      <div className="hero__aurora" aria-hidden="true">
        <span className="hero__aurora-core" />
        <span className="hero__aurora-ring hero__aurora-ring--one" />
        <span className="hero__aurora-ring hero__aurora-ring--two" />
      </div>

      <div className="hero__inner container--wide">
        <div className="hero__content" key={slide.id}>
          <p className="hero__eyebrow">
            <span className="hero__eyebrow-pill glass">
              <span className="live-dot" aria-hidden="true" />
              {t(`eyebrow${slide.msg}`)}
            </span>
          </p>
          <h1 className="hero__title">
            {t.rich(`title${slide.msg}`, {
              em: (chunks) => <em className="serif">{chunks}</em>,
            })}
          </h1>
          <p className="hero__copy">{t(`copy${slide.msg}`)}</p>
          <div className="hero__actions">
            <Link className="btn btn--dark btn--large" href={slide.href}>
              {t(`cta${slide.msg}`)}
              <ArrowUpRight size={16} strokeWidth={1.7} className="btn__arrow" aria-hidden="true" />
            </Link>
            <Link className="btn btn--light btn--large" href={slide.secondaryHref}>
              {t(`secondary${slide.msg}`)}
            </Link>
          </div>
          <div className="hero__meta-row">
            <span className="hero__meta">{t(`meta${slide.msg}`)}</span>
            <span className="hero__meta-sep" aria-hidden="true" />
            <span className="hero__rating">
              {rating ? (
                <>
                  {/* Decorative: the sentence beside it carries the claim. */}
                  <span className="star-row" aria-hidden="true">
                    {[1, 2, 3, 4, 5].map((position) => (
                      <Star
                        key={position}
                        size={11}
                        strokeWidth={1.7}
                        fill={position <= rating.filled ? "currentColor" : "none"}
                      />
                    ))}
                  </span>
                  {t("ratingNote", { rating: rating.average, count: rating.count })}
                </>
              ) : (
                t("metaNote")
              )}
            </span>
          </div>
        </div>

        <div
          className="hero__visual"
          style={{ "--hero-poster": `url("${poster}")` } as CSSProperties}
          onPointerEnter={() => setInspecting(true)}
          onPointerLeave={() => setInspecting(false)}
        >
          {/* The poster is the hero's largest paint. As a `background-image`
              it is only discovered once the element is styled and is fetched
              at the lowest priority, which put the first paint at 3.0 s on a
              phone; a real image is in the parser's HTML, so the preload
              scanner queues it at parse time. It sits under the study and
              steps aside when the scene or the turntable reports ready
              (§9.10 VF-9). */}
          {/* eslint-disable-next-line @next/next/no-img-element -- the LCP image, not content */}
          <img
            className="hero__poster"
            src={poster}
            alt=""
            fetchPriority="high"
            decoding="async"
            aria-hidden="true"
          />
          <div className="hero__visual-glow" aria-hidden="true" />
          <Hero3D variant={slide.variant} loadingLabel={t("sceneLoading")} />

          <div className="hero__chip hero__chip--top glass">
            <Sparkles size={13} strokeWidth={1.6} aria-hidden="true" />
            <span>{t(`chip${slide.msg}`)}</span>
          </div>
          <div className="hero__hint">
            <span className="hero__hint-ring" aria-hidden="true" />
            {t("dragHint")}
          </div>

          <div className="hero__product glass" key={`${slide.id}-card`}>
            <span className="hero__product-index">
              {String(index + 1).padStart(2, "0")}
              <span>/</span>
              {String(SLIDES.length).padStart(2, "0")}
            </span>
            <div className="hero__product-main">
              {Icon ? (
                <span className="hero__product-icon" aria-hidden="true">
                  <Icon size={17} strokeWidth={1.6} />
                </span>
              ) : null}
              <div>
                <p className="hero__product-tag">{product.tag}</p>
                <h2>{product.title}</h2>
                <p className="hero__product-detail">{product.detail}</p>
              </div>
            </div>
            <div className="hero__product-foot">
              {product.swatches.length ? (
                <div className="hero__swatches" aria-label={t("finishesLabel")}>
                  {product.swatches.map((color) => (
                    <span key={color} style={{ backgroundColor: color }} />
                  ))}
                </div>
              ) : (
                <span className="hero__product-detail">{t(`specFoot${slide.msg}`)}</span>
              )}
              {product.price ? <strong>{product.price}</strong> : null}
            </div>
            <Link className="hero__product-link" href={product.href} aria-label={product.title}>
              <ArrowUpRight size={16} strokeWidth={1.7} aria-hidden="true" />
            </Link>
          </div>

          <span className="hero__side-note" aria-hidden="true">
            {t("sideNote")}
          </span>
        </div>
      </div>

      <div className="hero__footer container--wide">
        <div className="hero__footer-note">
          <span className="hero__footer-badge">{t("footerBadge")}</span>
          <span className="hero__footer-divider" aria-hidden="true" />
          <span>{t("footerNote")}</span>
        </div>
        <div className="hero__controls">
          <div className="hero__arrows">
            <button
              type="button"
              className="icon-button hero__arrow"
              aria-label={t("previous")}
              onClick={() => goToSlide(index - 1)}
            >
              <ChevronLeft size={17} strokeWidth={1.7} />
            </button>
            <button
              type="button"
              className="icon-button hero__arrow"
              aria-label={t("next")}
              onClick={() => goToSlide(index + 1)}
            >
              <ChevronRight size={17} strokeWidth={1.7} />
            </button>
          </div>
          <div className="hero__dots" role="group" aria-label={t("dotsLabel")}>
            {SLIDES.map((item, slideIndex) => (
              <button
                key={item.id}
                type="button"
                className={`hero__dot ${slideIndex === index ? "is-active" : ""}`}
                aria-current={slideIndex === index ? "true" : undefined}
                onClick={() => goToSlide(slideIndex)}
              >
                <span className="visually-hidden">
                  {t("slideLabel", { current: slideIndex + 1, total: SLIDES.length })}
                </span>
                <span className="hero__dot-index">0{slideIndex + 1}</span>
                <span className="hero__dot-track">
                  <span
                    className="hero__dot-fill"
                    style={{
                      width:
                        slideIndex === index
                          ? `${Math.min(100, progress * 100)}%`
                          : slideIndex < index
                            ? "100%"
                            : "0%",
                    }}
                  />
                </span>
              </button>
            ))}
          </div>
          <button
            type="button"
            className="icon-button hero__pause"
            aria-label={paused ? t("play") : t("pause")}
            aria-pressed={paused}
            onClick={() => setPaused((current) => !current)}
          >
            {paused ? (
              <Play size={14} strokeWidth={1.8} fill="currentColor" />
            ) : (
              <Pause size={14} strokeWidth={1.8} />
            )}
          </button>
          <span className="hero__counter">
            <strong>0{index + 1}</strong>
            <span>/ 03</span>
          </span>
        </div>
      </div>

      <Link className="hero__scroll-cue" href="/portrait-studio" aria-label={t("scrollCue")}>
        <span>{t("scrollCue")}</span>
        <ArrowRight size={14} strokeWidth={1.6} aria-hidden="true" />
      </Link>
    </section>
  );
}
