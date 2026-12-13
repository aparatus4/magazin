#!/usr/bin/env node
/**
 * Read-only axe audit of a deployed storefront at two widths.
 *
 *   node scripts/qa/a11y-staging.mjs --base=https://www.3dprintstudio.ro
 *
 * Injects axe-core from the workspace's pnpm store (it is not a declared
 * dependency; the 2026-12-03 audit used the same package). Reports WCAG
 * 2.0/2.1/2.2 A+AA violations plus horizontal overflow, with the offending
 * selector for each node. Never mutates the target.
 */
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

import { resolveChromePath } from "../browser-path.mjs";

const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, "").split("=");
    return [key, rest.join("=")];
  }),
);

const BASE = (args.base ?? process.env.QA_BASE_URL ?? "https://www.3dprintstudio.ro").replace(/\/$/, "");
const OUT = args.out ?? path.join(process.cwd(), "docs/qa/last-a11y.json");

const AXE = fs.readFileSync(
  path.join(
    process.cwd(),
    "node_modules/.pnpm/axe-core@4.14.0/node_modules/axe-core/axe.min.js",
  ),
  "utf8",
);

const ROUTES = [
  "/ro",
  "/en",
  "/ro/shop",
  "/ro/shop/home-living",
  "/ro/search?q=vas",
  "/ro/search?q=zzzzzz",
  "/ro/products/halo-lamp",
  "/ro/collections",
  "/ro/portrait-studio",
  "/ro/custom-printing",
  "/ro/custom-printing/quote",
  "/ro/materials",
  "/ro/projects",
  "/ro/reviews",
  "/ro/about",
  "/ro/account/login",
];

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 1000 },
  { name: "mobile", width: 390, height: 844 },
];

const RUN_ONLY = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const browser = await chromium.launch({ executablePath: resolveChromePath(), headless: true });
const report = [];
const failures = [];

for (const viewport of VIEWPORTS) {
  for (const route of ROUTES) {
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      locale: "ro-RO",
    });
    const page = await context.newPage();
    const key = `${viewport.name}${route}`;
    try {
      await page.goto(`${BASE}${route}`, { waitUntil: "domcontentloaded", timeout: 45_000 });
      await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
      await page.evaluate(() => {
        for (const image of Array.from(document.images)) image.loading = "eager";
        return document.fonts?.ready;
      });
      await page.waitForTimeout(800);

      await page.addScriptTag({ content: AXE });
      const result = await page.evaluate(async (runOnly) => {
        // @ts-expect-error injected global
        return window.axe.run(document, { runOnly, resultTypes: ["violations"] });
      }, RUN_ONLY);

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );

      const row = {
        route,
        viewport: viewport.name,
        violations: result.violations.map((violation) => ({
          id: violation.id,
          impact: violation.impact,
          help: violation.help,
          nodes: violation.nodes.map((node) => ({
            target: node.target,
            summary: (node.failureSummary ?? "").split("\n").slice(0, 3).join(" | "),
          })),
        })),
        overflowPx: overflow,
      };
      report.push(row);
      if (row.violations.length) {
        failures.push(`${key}: ${row.violations.map((v) => v.id).join(", ")}`);
      }
      if (overflow > 1) failures.push(`${key}: horizontal overflow ${overflow}px`);
      console.log(
        `${row.violations.length || overflow > 1 ? "FAIL" : "PASS"}  ${key}` +
          (row.violations.length
            ? ` — ${row.violations.map((v) => `${v.id}(${v.nodes.length})`).join(" ")}`
            : "") +
          (overflow > 1 ? ` — overflow ${overflow}px` : ""),
      );
    } catch (error) {
      failures.push(`${key}: ${String(error).split("\n")[0]}`);
      console.log(`ERROR ${key} — ${String(error).split("\n")[0]}`);
    }
    await context.close();
  }
}

await browser.close();
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({ base: BASE, at: new Date().toISOString(), report }, null, 2));

const total = report.reduce((sum, row) => sum + row.violations.length, 0);
console.log(`\na11y: ${report.length} page-loads, ${total} violation groups, ${failures.length} failing checks`);
for (const failure of failures.slice(0, 40)) console.log(`  ${failure}`);
console.log(`report: ${OUT}`);
if (failures.length) process.exitCode = 1;
