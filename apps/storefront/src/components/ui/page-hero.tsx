import type { ReactNode } from "react";

export function PageHero({
  label,
  title,
  intro,
}: {
  label: string;
  title: ReactNode;
  intro?: string;
}) {
  return (
    <section className="page-hero">
      <div className="container page-hero__inner">
        <p className="section-label">{label}</p>
        <h1 className="page-hero__title">{title}</h1>
        {intro ? <p className="page-hero__intro">{intro}</p> : null}
      </div>
    </section>
  );
}
