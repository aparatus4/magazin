import { withPayload } from "@payloadcms/next/withPayload"
import type { NextConfig } from "next"
import path from "path"
import { fileURLToPath } from "url"

import { securityHeaders } from "./src/lib/security/headers"

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

const nextConfig: NextConfig = {
  images: {
    localPatterns: [
      {
        pathname: "/api/media/file/**",
      },
    ],
  },
  /**
   * The admin is a session-bearing surface (§9.8 item 1), so every response
   * carries the strict CSP and its companions. `dev` is derived from the same
   * NODE_ENV the server itself uses: `next dev` gets the two allowances HMR
   * needs (eval, websocket), and nothing else changes between the modes.
   */
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders({ dev: process.env.NODE_ENV !== "production" }),
      },
    ]
  },
  webpack: (webpackConfig) => {
    webpackConfig.resolve.extensionAlias = {
      ".cjs": [".cts", ".cjs"],
      ".js": [".ts", ".tsx", ".js", ".jsx"],
      ".mjs": [".mts", ".mjs"],
    }

    return webpackConfig
  },
  turbopack: {
    // pnpm links dependencies from the workspace root, so Turbopack must be
    // allowed to resolve outside this app directory.
    root: path.resolve(dirname, "../.."),
  },
}

export default withPayload(nextConfig, { devBundleServerPackages: false })
