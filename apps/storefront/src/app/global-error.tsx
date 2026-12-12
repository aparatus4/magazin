"use client";

import "../styles/tokens.css";
import "../styles/globals.css";

/**
 * Last-resort 500 page. It replaces the root layout, so it owns its document
 * and cannot use next-intl, metadata exports, or the site chrome. Copy is
 * bilingual because the locale segment is unavailable when this renders.
 */
export default function GlobalError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  // Only the digest reaches the client for server errors; it is the single
  // handle for matching a report to the server log.
  const digest =
    typeof error === "object" &&
    error !== null &&
    "digest" in error &&
    typeof (error as { digest?: unknown }).digest === "string"
      ? ((error as { digest: string }).digest as string)
      : null;

  return (
    <html lang="ro" data-scroll-behavior="smooth">
      <body>
        <title>Ceva nu a funcționat — 3D Print Studio</title>
        <main className="section">
          <div className="container page-hero__inner">
            <p className="section-label">500</p>
            <h1 className="page-hero__title">Ceva nu a funcționat.</h1>
            <p className="page-hero__intro">
              Încearcă din nou. Dacă problema persistă, scrie-ne.
            </p>
            <p className="page-hero__intro" lang="en">
              Something went wrong. Try again in a moment.
            </p>
            <button
              className="btn btn--dark"
              type="button"
              onClick={() => retry()}
              style={{ marginTop: 28 }}
            >
              Încearcă din nou
            </button>
            {digest ? (
              <p className="cart-totals__note" style={{ marginTop: 24 }}>
                Cod de referință: {digest}
              </p>
            ) : null}
          </div>
        </main>
      </body>
    </html>
  );
}
