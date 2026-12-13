"use client";

import { useState, type ReactNode } from "react";

/**
 * A private image behind the `/api/private/...` proxy.
 *
 * The browser cannot ask for these bytes any other way — the URL is
 * cookie-authenticated and answers a coded 404/503 when there is nothing to
 * deliver (no private bucket in this environment, an asset retired by
 * retention, a session that expired mid-page). A bare `<img>` would draw a
 * broken-image glyph; this swaps in the caller's honest fallback instead, so a
 * missing preview reads as "sent separately" rather than as a broken site.
 *
 * `onError` is an event, not an effect: nothing writes state during render or
 * hydration.
 */
export function PrivateImage({
  src,
  alt,
  className,
  fallback,
}: {
  src: string;
  alt: string;
  className?: string;
  fallback: ReactNode;
}) {
  const [failed, setFailed] = useState(false);

  if (failed) return <>{fallback}</>;

  return (
    // The proxy already enforces the MIME allowlist and `no-store`; next/image
    // would put an optimizer cache in front of a private object, so a plain
    // <img> is the correct element here.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className={className}
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}
