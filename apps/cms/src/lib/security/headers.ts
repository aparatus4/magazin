/**
 * Security headers for the Payload admin (§9.8 item 1: "strict CSP").
 *
 * The CMS serves the editorial admin plus its own media API and never renders
 * storefront pages, so the policy can be closed down hard. Three rules matter:
 *
 * 1. **The directives are named explicitly instead of leaning on `default-src`.**
 *    A bare `default-src 'self'` is not a strict CSP: an injected form post or a
 *    websocket is still allowed because nothing said no.
 * 2. **The dev policy is the production policy plus what a dev server needs**
 *    (`'unsafe-eval'` for HMR and a websocket in `connect-src`). One function
 *    means the policy verified in dev is the one that ships, minus two
 *    allowances - rather than two policies that drift apart.
 * 3. **`frame-ancestors 'none'`, `object-src 'none'` and `base-uri 'self'` are
 *    the part that protects a session.** The admin holds an editor's cookie, so
 *    it must not be framed, plugged in (Flash/PDF), or re-based.
 *
 * Payload's admin injects its runtime config and its style sheets inline, so
 * `'unsafe-inline'` is required in both `script-src` and `style-src`: that is a
 * documented property of the admin SPA, not a shortcut. Everything else
 * (connects, forms, fonts, workers) stays closed.
 *
 * Pure module: no `process.env` read, no clock, so it can be unit-tested and
 * imported both by `next.config.ts` and by a verification script.
 */

export interface CspOptions {
  /** True on `next dev`, where HMR needs eval and a websocket. */
  dev: boolean
  /** Extra origins the admin may fetch from (a separate media/CDN host). */
  extraConnectOrigins?: readonly string[]
}

/** The policy as one header value. */
export const buildCsp = ({ dev, extraConnectOrigins = [] }: CspOptions): string => {
  const scriptSrc = dev
    ? "'self' 'unsafe-inline' 'unsafe-eval'"
    : "'self' 'unsafe-inline'"

  const connectSrc = [
    "'self'",
    ...extraConnectOrigins,
    // HMR talks over a websocket in dev only.
    ...(dev ? ["ws:", "wss:"] : []),
  ]

  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSrc.join(" ")}`,
    "worker-src 'self' blob:",
    "media-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    // Only meaningful over TLS; a plain-http dev server would ignore it anyway.
    ...(dev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ")
}

/**
 * Every header the CMS answers with. `dev` also decides whether a strict
 * transport policy is safe to send: HSTS on a loopback http origin is ignored
 * by browsers but is wrong to advertise, so production builds only.
 */
export const securityHeaders = (options: CspOptions): { key: string; value: string }[] => [
  { key: "content-security-policy", value: buildCsp(options) },
  { key: "x-content-type-options", value: "nosniff" },
  { key: "referrer-policy", value: "no-referrer" },
  // Legacy clients that predate `frame-ancestors`. Redundant on purpose.
  { key: "x-frame-options", value: "DENY" },
  {
    key: "permissions-policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
  ...(options.dev
    ? []
    : [
        { key: "strict-transport-security", value: "max-age=31536000; includeSubDomains" },
      ]),
]
