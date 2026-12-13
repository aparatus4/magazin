/**
 * Storefront response headers (PLAN.md §8.7.3 L).
 *
 * **Why the script policy is not nonce-based.** §8.7.3 L proposed
 * `script-src 'self' 'nonce-{n}' 'strict-dynamic'`. Next.js only applies a
 * nonce while server-rendering a request, and its own documentation states that
 * Partial Prerendering is incompatible with nonce-based CSP because the
 * prerendered shell is built with no request and therefore no nonce
 * (`node_modules/next/dist/docs/01-app/02-guides/content-security-policy.md`,
 * "PPR is incompatible with nonce-based CSP"). The storefront is PPR by design
 * and its LCP/CLS budgets were measured on that shape, so this module keeps
 * `'unsafe-inline'` for scripts and styles — the residual XSS surface is
 * recorded as D-81 rather than hidden. Everything that can be closed without a
 * nonce is closed: no remote script origins beyond Stripe/Turnstile, no remote
 * styles, a locked connect-src, `object-src 'none'`, `base-uri 'none'`,
 * `form-action 'self'` and `frame-ancestors 'none'`.
 *
 * Kept pure (env in, headers out) so `test/security-headers.test.mjs` can pin
 * both modes without a running server, the same split as `apps/cms`.
 */

export interface StorefrontHeaderEnv {
  isProduction: boolean;
  siteUrl?: string;
  /** The browser-facing Medusa origin (`NEXT_PUBLIC_MEDUSA_URL`). */
  medusaUrl?: string;
  /** Public asset origin (`NEXT_PUBLIC_ASSET_BASE_URL`), e.g. an R2/Supabase bucket. */
  assetBaseUrl?: string;
  /**
   * The private object-storage endpoint the browser PUTs to (`R2_PRIVATE_ENDPOINT`).
   *
   * The uploader asks the server for one presigned URL and then PUTs the bytes
   * itself, so the browser's `connect-src` has to name that origin — without it
   * `fetch` is blocked before a byte leaves the page, which is how E2E journey 2
   * failed on 2026-12-12. It is an origin, never a credential: the signature
   * lives in the URL the server just signed.
   */
  privateStorageUrl?: string;
}

const STRIPE_SCRIPT = "https://js.stripe.com";
const STRIPE_FRAME = "https://hooks.stripe.com";
const STRIPE_API = "https://api.stripe.com";
const STRIPE_IMAGES = "https://*.stripe.com";
const TURNSTILE = "https://challenges.cloudflare.com";

function origin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

const unique = (values: Array<string | null>) =>
  [...new Set(values.filter((value): value is string => Boolean(value)))];

export function buildStorefrontCsp(env: StorefrontHeaderEnv): string {
  const medusa = origin(env.medusaUrl);
  const assets = origin(env.assetBaseUrl);
  const privateStorage = origin(env.privateStorageUrl);

  const scriptSrc = unique([
    "'self'",
    "'unsafe-inline'",
    // Next's dev server evaluates modules; production never needs eval.
    env.isProduction ? null : "'unsafe-eval'",
    STRIPE_SCRIPT,
    TURNSTILE,
  ]);

  const directives = [
    "default-src 'self'",
    `script-src ${scriptSrc.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src ${unique(["'self'", "data:", "blob:", assets, STRIPE_IMAGES]).join(" ")}`,
    "font-src 'self' data:",
    `connect-src ${unique(["'self'", medusa, privateStorage, STRIPE_API, TURNSTILE]).join(" ")}`,
    "worker-src 'self' blob:",
    `frame-src ${unique([STRIPE_SCRIPT, STRIPE_FRAME, TURNSTILE]).join(" ")}`,
    "media-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];

  if (env.isProduction) directives.push("upgrade-insecure-requests");

  return directives.join("; ");
}

export interface ResponseHeader {
  key: string;
  value: string;
}

export function storefrontSecurityHeaders(
  env: StorefrontHeaderEnv,
): ResponseHeader[] {
  const headers: ResponseHeader[] = [
    { key: "Content-Security-Policy", value: buildStorefrontCsp(env) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    {
      key: "Permissions-Policy",
      value: 'camera=(), microphone=(), geolocation=(), payment=(self "https://js.stripe.com")',
    },
  ];

  if (env.isProduction) {
    // No `preload`: submission is a one-way door and the domain is new (D-81).
    headers.push({
      key: "Strict-Transport-Security",
      value: "max-age=63072000; includeSubDomains",
    });
  }

  return headers;
}
