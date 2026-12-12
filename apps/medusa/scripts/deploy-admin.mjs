#!/usr/bin/env node
/**
 * Publish the built Medusa Admin SPA to Cloudflare Pages.
 *
 * The Admin is a static Vite bundle: `index.html` plus hashed assets. Pages
 * hosts it as static files and needs two generated control files:
 *
 *   _redirects  SPA fallback so /orders/123 loads index.html, not a 404.
 *   _headers    Baseline security headers, with connect-src pinned to the
 *               Medusa API origin the Admin actually calls.
 *
 * Usage (from apps/medusa):
 *   pnpm admin:build
 *   ADMIN_BACKEND_URL=https://api.example.com node scripts/deploy-admin.mjs --dry-run
 *   CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... \
 *     node scripts/deploy-admin.mjs --project forma-admin
 *
 * The build must run with ADMIN_BACKEND_URL set: Medusa bakes the Admin's API
 * origin at build time, and a bundle built for localhost cannot talk to the
 * deployed API. Rebuild whenever the API origin changes.
 */
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const value = (flag, fallback) => {
  const index = args.indexOf(flag);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const dryRun = has("--dry-run") || !process.env.CLOUDFLARE_API_TOKEN;
const project = value("--project", process.env.ADMIN_PAGES_PROJECT ?? "forma-admin");
const outputDir = resolve(process.env.ADMIN_BUILD_DIR ?? ".medusa/admin");
const backendUrl = process.env.ADMIN_BACKEND_URL?.replace(/\/+$/, "");

const fail = (message) => {
  console.error(`deploy-admin: ${message}`);
  process.exit(1);
};

if (!backendUrl) {
  fail("ADMIN_BACKEND_URL is required (the API origin the Admin calls).");
}

let files;
try {
  files = await readdir(outputDir);
} catch {
  fail(`no build at ${outputDir}. Run \`pnpm admin:build\` first.`);
}
if (!files.includes("index.html")) {
  fail(`${outputDir} has no index.html — rebuild the Admin.`);
}

// The build must run with ADMIN_BACKEND_URL set: Medusa bakes the Admin's API
// origin into the bundle at build time, and a bundle built for localhost cannot
// talk to the deployed API. There is no reliable runtime marker to inspect
// here, so this is documented rather than guessed at.
const redirects = "/* /index.html 200\n";
const headers = [
  "/*",
  "  X-Frame-Options: DENY",
  "  X-Content-Type-Options: nosniff",
  "  Referrer-Policy: strict-origin-when-cross-origin",
  "  Permissions-Policy: camera=(), microphone=(), geolocation=()",
  `  Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: ${backendUrl}; font-src 'self' data:; connect-src 'self' ${backendUrl}; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`,
  "",
].join("\n");

await mkdir(outputDir, { recursive: true });
await writeFile(join(outputDir, "_redirects"), redirects, "utf8");
await writeFile(join(outputDir, "_headers"), headers, "utf8");

console.log(`deploy-admin: prepared ${outputDir} for Pages`);
console.log(`  project    : ${project}`);
console.log(`  API origin : ${backendUrl}`);
console.log(`  SPA fallback and security headers written`);

if (dryRun) {
  console.log(
    "\ndeploy-admin: dry run. To publish:\n" +
      `  CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… node scripts/deploy-admin.mjs --project ${project}`,
  );
  process.exit(0);
}

const child = spawn(
  "npx",
  ["--yes", "wrangler@^4", "pages", "deploy", outputDir, "--project-name", project],
  { stdio: "inherit" },
);
child.on("exit", (code) => process.exit(code ?? 1));
