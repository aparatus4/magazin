import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { REVIEW_PHOTO_LIMITS } from "@forma/contracts/review";
import { storefrontSecurityHeaders } from "./src/lib/security/headers";

const assetBaseUrl = process.env.NEXT_PUBLIC_ASSET_BASE_URL;
// The Payload CMS serves project/journal media from its own origin
// (`/api/media/file/...`), so editorial images need a remote pattern too. It is
// a server-only variable — the browser never talks to the CMS.
const cmsBaseUrl = process.env.CMS_BASE_URL;

function originPattern(value: string | undefined) {
  if (!value) return [];

  try {
    const url = new URL(value);
    return [
      {
        protocol: url.protocol.replace(":", "") as "http" | "https",
        hostname: url.hostname,
        port: url.port,
        pathname: "/**",
      },
    ];
  } catch {
    return [];
  }
}

function assetRemotePatterns() {
  const patterns = originPattern(assetBaseUrl);
  const cms = originPattern(cmsBaseUrl);

  // Dedupe on host **and port**: two origins can share a hostname and differ by
  // port (the dev storefront on :3000 and the CMS on :3001 do exactly that), and
  // skipping the second pattern silently makes every CMS image a 400 from the
  // optimizer — "url parameter is not allowed".
  const cmsPattern = cms[0];
  const alreadyAllowed = patterns.some(
    (pattern) =>
      pattern.hostname === cmsPattern?.hostname && (pattern.port ?? "") === (cmsPattern?.port ?? ""),
  );

  if (cmsPattern && !alreadyAllowed) {
    patterns.push(cmsPattern);
  }

  return patterns;
}

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    globalNotFound: true,
    /**
     * A review may carry three 5 MB photos, and the Server Action body is the
     * form itself. The ceiling is the contract's own intake budget plus the
     * envelope, so the parser and `REVIEW_PHOTO_LIMITS` cannot disagree. Every
     * action still validates its own fields; this is a transport bound, not a
     * permission.
     */
    serverActions: { bodySizeLimit: `${REVIEW_PHOTO_LIMITS.count * 5 + 5}mb` },
  },
  images: {
    /**
     * PLAN.md §8.2 asks for AVIF/WebP. Next's default is WebP only; the browser
     * negotiates through `Accept`, so a client that cannot read AVIF still gets
     * WebP. AVIF costs more CPU on the first optimization of each size, then is
     * cached like any other derivative.
     */
    formats: ["image/avif", "image/webp"],
    remotePatterns: assetRemotePatterns(),
    /**
     * Development only. Next 16 refuses an upstream image whose hostname resolves
     * to a private address (an SSRF guard) — and in dev both the storefront and
     * the CMS run on loopback, so every editorial image would answer 400 through
     * the optimizer. The flag is scoped to non-production builds; a deployed
     * storefront reads its CMS on a public origin, where the guard stays armed.
     */
    dangerouslyAllowLocalIP: process.env.NODE_ENV !== "production",
  },
  /**
   * Every response carries the storefront policy (PLAN.md §8.7.3 L). It lives
   * here rather than in Caddy so the same headers are exercised in dev, the
   * E2E journeys and the deployed origin; `storefrontSecurityHeaders` is a pure
   * module with its own tests, and D-81 records why the script policy is not
   * nonce-based (PPR and nonces are incompatible in Next 16).
   */
  async headers() {
    // Fail-closed crawl policy: an origin that has not been declared launchable
    // says `noindex` on every response, which is what Google honours even for a
    // page it found through a link. `robots.txt` carries the same decision; the
    // header covers the URLs a crawler reaches without reading it.
    //
    // Both halves are decided at **build** time: Next writes these rules into
    // routes-manifest.json and `next start` serves them from there, so a runtime
    // env change cannot weaken or strengthen them. That is why the value is a
    // compose build arg (and declared in Dockerfile.storefront) rather than an
    // `environment:` entry — and it is the property that keeps the header and
    // robots.txt from ever disagreeing, which a split would allow.
    const indexable = (process.env.SITE_INDEXABLE ?? "").trim().toLowerCase() === "true";

    return [
      {
        source: "/:path*",
        headers: [
          ...storefrontSecurityHeaders({
            isProduction: process.env.NODE_ENV === "production",
            siteUrl: process.env.NEXT_PUBLIC_SITE_URL,
            medusaUrl: process.env.NEXT_PUBLIC_MEDUSA_URL,
            assetBaseUrl: process.env.NEXT_PUBLIC_ASSET_BASE_URL,
            // The uploader PUTs the bytes itself, so the private bucket must be
            // reachable from the page's own CSP (§8.7.3 L; E2E journey 2).
            privateStorageUrl: process.env.R2_PRIVATE_ENDPOINT,
          }),
          ...(indexable
            ? []
            : [{ key: "X-Robots-Tag", value: "noindex, nofollow" }]),
        ],
      },
    ];
  },
};

const withNextIntl = createNextIntlPlugin();

export default withNextIntl(nextConfig);
