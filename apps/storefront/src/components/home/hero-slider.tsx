"use client";

import { ArrowUpRight, Pause, Play } from "lucide-react";
import Image from "next/image";
import { useTranslations } from "next-intl";
import { useEffect, useState, type KeyboardEvent } from "react";
import { Link } from "@/i18n/navigation";

const SLIDES = [
  {
    id: "1",
    href: "/portrait-studio",
    image: "/renders/portrait-bust.jpg",
  },
  {
    id: "2",
    href: "/shop",
    image: "/renders/mobius-vase.jpg",
  },
  {
    id: "3",
    href: "/custom-printing",
    image: "/renders/echo-house.jpg",
  },
] as const;

const ROTATION_MS = 7000;

export function HeroSlider() {
  const t = useTranslations("Home.Hero");
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false);
  const [interacting, setInteracting] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [pageHidden, setPageHidden] = useState(false);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const onVisibility = () => setPageHidden(document.visibilityState === "hidden");
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    if (paused || interacting || reducedMotion || pageHidden) return;

    const timeout = window.setTimeout(() => {
      setActive((current) => (current + 1) % SLIDES.length);
    }, ROTATION_MS);

    return () => window.clearTimeout(timeout);
  }, [active, paused, interacting, reducedMotion, pageHidden]);

  const slide = SLIDES[active];
  const goTo = (index: number) => setActive((index + SLIDES.length) % SLIDES.length);

  // Arrow keys work wherever focus sits inside the carousel, so the slides are
  // reachable without tabbing through the controls, and the rotation stops while
  // the visitor is reading or deciding.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      goTo(active - 1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      goTo(active + 1);
    }
  };

  return (
    <section
      className="hero"
      aria-roledescription="carousel"
      aria-label={t("carouselLabel")}
      onKeyDown={onKeyDown}
      onFocus={() => setInteracting(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setInteracting(false);
        }
      }}
    >
      <div className="container hero__inner">
        <div className="hero__copy">
          <div className="hero__slide is-active" key={slide.id}>
            <p className="hero__eyebrow">
              <span className="live-dot" aria-hidden="true" />
              {t(`eyebrow${slide.id}`)}
            </p>
            <h1 className="hero__title">
              {t.rich(`title${slide.id}`, {
                em: (chunks) => <em className="serif">{chunks}</em>,
              })}
            </h1>
            <p className="hero__text">{t(`copy${slide.id}`)}</p>
            <div className="hero__actions">
              <Link className="btn btn--dark" href={slide.href}>
                {t(`cta${slide.id}`)}
                <ArrowUpRight className="btn__arrow" size={16} strokeWidth={1.8} />
              </Link>
            </div>
            <div className="hero__meta">
              <span className="pill">FORMA · România</span>
              <span>{t(`eyebrow${slide.id}`)}</span>
            </div>
          </div>

          <div className="hero__controls">
            <button
              type="button"
              className="hero__control"
              aria-label={t("previous")}
              onClick={() => goTo(active - 1)}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M10 3 5 8l5 5"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            <div className="hero__dots" role="group" aria-label={t("slideLabel", { current: active + 1, total: SLIDES.length })}>
              {SLIDES.map((item, index) => (
                <button
                  key={item.id}
                  type="button"
                  className={`hero__dot ${index === active ? "is-active" : ""}`}
                  aria-label={t("slideLabel", { current: index + 1, total: SLIDES.length })}
                  aria-current={index === active ? "true" : undefined}
                  onClick={() => goTo(index)}
                />
              ))}
            </div>
            <button
              type="button"
              className="hero__control"
              aria-label={t("next")}
              onClick={() => goTo(active + 1)}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="m6 3 5 5-5 5"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            <button
              type="button"
              className="hero__control"
              aria-label={paused ? t("play") : t("pause")}
              aria-pressed={paused}
              onClick={() => setPaused((value) => !value)}
            >
              {paused ? (
                <Play size={13} strokeWidth={1.7} />
              ) : (
                <Pause size={13} strokeWidth={1.7} />
              )}
            </button>
          </div>
        </div>

        <div className="hero__media" data-slide={active + 1}>
          {SLIDES.map((item, index) => (
            <Image
              key={item.id}
              src={item.image}
              alt={t(`imageAlt${item.id}`)}
              fill
              priority={index === 0}
              sizes="(max-width: 1080px) 100vw, 48vw"
              style={{
                opacity: index === active ? 1 : 0,
                transition: "opacity 0.7s var(--ease-out)",
              }}
              aria-hidden={index !== active}
            />
          ))}
          <span className="hero__badge">
            <span className="live-dot" aria-hidden="true" />
            {t(`eyebrow${slide.id}`)}
          </span>
        </div>
      </div>
    </section>
  );
}
