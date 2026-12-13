import type { ReactNode } from "react";

export function PageHero({
  label,
  title,
  intro,
  focusId,
}: {
  label: string;
  title: ReactNode;
  intro?: string;
  /**
   * Gives the `h1` this id and makes it programmatically focusable. A route
   * reached by a client-side navigation is never announced on its own, so the
   * page that arrives this way focuses its own heading (see `FocusOnMount`).
   */
  focusId?: string;
}) {
  return (
    <section className="page-hero">
      <div className="container page-hero__inner">
        <p className="section-label">{label}</p>
        <h1
          className="page-hero__title"
          id={focusId}
          tabIndex={focusId ? -1 : undefined}
        >
          {title}
        </h1>
        {intro ? <p className="page-hero__intro">{intro}</p> : null}
      </div>
    </section>
  );
}
