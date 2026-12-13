"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";

/**
 * Error boundary for the storefront segment. The store layout (header, footer,
 * skip link) stays mounted; only the failed page is replaced.
 *
 * Copy is localized and deliberately generic. Nothing from the thrown value is
 * rendered: in production Next forwards a generic message for server errors,
 * and the only useful link back to the server log is the digest.
 */

function readDigest(error: unknown): string | null {
  if (error instanceof Error) {
    const digest = (error as Error & { digest?: unknown }).digest;
    if (typeof digest === "string" && digest.trim()) return digest;
  }

  return null;
}

export default function StoreError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  const t = useTranslations("Errors");
  const digest = readDigest(error);

  useEffect(() => {
    // Log the digest (or the raw value for client-thrown errors) so a report
    // can be matched against the server log. Never show this to the visitor.
    console.error("[storefront] Route error", digest ?? error);
  }, [digest, error]);

  return (
    <section className="section">
      <div className="container page-hero__inner">
        <p className="section-label">{t("label")}</p>
        <h1 className="page-hero__title">{t("title")}</h1>
        <p className="page-hero__intro">{t("copy")}</p>

        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 12,
            marginTop: 28,
          }}
        >
          <button className="btn btn--dark" type="button" onClick={() => retry()}>
            {t("retry")}
          </button>
          <Link className="btn btn--light" href="/">
            {t("home")}
          </Link>
        </div>

        {digest ? (
          <p className="cart-totals__note" style={{ marginTop: 24 }}>
            {t("reference", { digest })}
          </p>
        ) : null}
      </div>
    </section>
  );
}
