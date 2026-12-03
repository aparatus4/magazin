import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const assetBaseUrl = process.env.NEXT_PUBLIC_ASSET_BASE_URL;

function assetRemotePattern() {
  if (!assetBaseUrl) return [];

  try {
    const url = new URL(assetBaseUrl);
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

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    globalNotFound: true,
  },
  images: {
    remotePatterns: assetRemotePattern(),
  },
};

const withNextIntl = createNextIntlPlugin();

export default withNextIntl(nextConfig);
