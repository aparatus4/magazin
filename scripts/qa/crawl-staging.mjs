#!/usr/bin/env node
/**
 * Read-only crawl of a deployed storefront. Fetches every URL in the sitemap
 * and checks the things a launch gate promises: HTTP status, canonical, the
 * ro/en hreflang pair, Open Graph, JSON-LD presence, noindex, and any
 * localhost/private host that leaked into public HTML.
 *
 *   node scripts/qa/crawl-staging.mjs --base=https://www.3dprintstudio.ro
 *
 * It never mutates the target: GET only, no forms, no cart.
 */
import fs from "node:fs";
import path from "node:path";

const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, "").split("=");
    return [key, rest.join("=")];
  }),
);

const BASE = (args.base ?? process.env.QA_BASE_URL ?? "https://www.3dprintstudio.ro").replace(/\/$/, "");
const OUT = args.out ?? path.join(process.cwd(), "docs/qa/last-crawl.json");
const LIMIT = Number(args.limit ?? 0);

const results = [];
const problems = [];

const get = async (url, expectHtml = true) => {
  const started = Date.now();
  const response = await fetch(url, {
    redirect: "follow",
    headers: { "user-agent": "FORMA-QA-crawl/1.0 (+read-only)" },
    signal: AbortSignal.timeout(30_000),
  });
  const body = expectHtml ? await response.text() : "";
  return { status: response.status, headers: response.headers, body, ms: Date.now() - started };
};

const firstMatch = (html, pattern) => {
  const match = html.match(pattern);
  if (!match) return null;
  return (match[1] ?? match[0]).trim();
};

const attr = (tag, name) => {
  if (!tag) return null;
  const match = tag.match(new RegExp(`${name}="([^"]*)"`, "i"));
  return match ? match[1] : null;
};

const sitemap = await get(`${BASE}/sitemap.xml`, true);
if (sitemap.status !== 200) {
  console.error(`sitemap: ${sitemap.status}`);
  process.exit(2);
}

const locs = [...sitemap.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
const unique = [...new Set(locs)];
const toCheck = LIMIT > 0 ? unique.slice(0, LIMIT) : unique;

console.log(`sitemap: ${locs.length} locs, ${unique.length} unique — checking ${toCheck.length}`);

const robots = await get(`${BASE}/robots.txt`, false);
const robotsText = await robots.headers.get("content-type")?.includes("text")
  ? await (await fetch(`${BASE}/robots.txt`)).text()
  : "";
if (robots.status !== 200) problems.push(`robots.txt is ${robots.status}`);
if (robots.status === 200 && !robotsText.includes("Sitemap:")) problems.push("robots.txt has no Sitemap: line");

const pushProblem = (url, kind, detail = "") =>
  problems.push(`${kind}: ${url}${detail ? ` — ${detail}` : ""}`);

for (const url of toCheck) {
  try {
    const { status, headers, body, ms } = await get(url);
    const row = { url, status, ms, bytes: body.length };

    if (status !== 200) {
      pushProblem(url, `HTTP ${status}`);
      results.push(row);
      continue;
    }

    row.lang = attr(firstMatch(body, /<html[^>]*>/i), "lang");
    row.title = firstMatch(body, /<title>([^<]*)<\/title>/i);
    const descriptionTag = firstMatch(body, /<meta[^>]+name="description"[^>]*>/i);
    row.description = attr(descriptionTag, "content");
    const canonicalTag = firstMatch(body, /<link[^>]+rel="canonical"[^>]*>/i);
    row.canonical = attr(canonicalTag, "href");
    const ogUrlTag = firstMatch(body, /<meta[^>]+property="og:url"[^>]*>/i);
    row.ogUrl = attr(ogUrlTag, "content");
    const ogImageTag = firstMatch(body, /<meta[^>]+property="og:image"[^>]*>/i);
    row.ogImage = attr(ogImageTag, "content");
    row.jsonLd = (body.match(/application\/ld\+json/g) ?? []).length;
    row.noindex = /name="robots"[^>]*content="[^"]*noindex/i.test(body) ||
      (headers.get("x-robots-tag") ?? "").includes("noindex");

    const alternates = [...body.matchAll(/<link[^>]+rel="alternate"[^>]*>/gi)]
      .map((m) => m[0])
      .map((tag) => ({ hreflang: attr(tag, "hreflang"), href: attr(tag, "href") }))
      .filter((item) => item.hreflang);

    row.hreflangs = alternates.map((item) => item.hreflang);
    const hasRo = alternates.some((item) => item.hreflang === "ro");
    const hasEn = alternates.some((item) => item.hreflang === "en");

    if (!row.title) pushProblem(url, "missing title");
    if (!row.description) pushProblem(url, "missing meta description");
    if (!row.canonical) pushProblem(url, "missing canonical");
    if (row.canonical && !row.canonical.startsWith("https://www.3dprintstudio.ro")) {
      pushProblem(url, "canonical host", row.canonical);
    }
    if (!hasRo || !hasEn) pushProblem(url, "hreflang pair", JSON.stringify(row.hreflangs));
    if (!row.ogUrl) pushProblem(url, "missing og:url");
    if (!row.ogImage) pushProblem(url, "missing og:image");
    if (row.jsonLd === 0) pushProblem(url, "no JSON-LD");
    if (row.lang !== "ro" && row.lang !== "en") pushProblem(url, "wrong html lang", String(row.lang));
    if (/localhost|127\.0\.0\.1|http:\/\/medusa|https:\/\/api\.3dprintstudio\.ro/.test(body)) {
      pushProblem(url, "private/dev host in HTML");
    }
    if (row.noindex) pushProblem(url, "noindex kept in sitemap");

    results.push(row);
  } catch (error) {
    pushProblem(url, "fetch failed", String(error?.message ?? error));
  }
}

const tally = {
  base: BASE,
  at: new Date().toISOString(),
  sitemapLocs: locs.length,
  uniqueLocs: unique.length,
  checked: results.length,
  ok: results.filter((row) => row.status === 200).length,
  problems: problems.length,
  robotsStatus: robots.status,
  results,
  problemList: problems,
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(tally, null, 2));

console.log(`ok: ${tally.ok}/${tally.checked} — problems: ${problems.length}`);
for (const problem of problems.slice(0, 40)) console.log(`  ${problem}`);
console.log(`report: ${OUT}`);
if (problems.length) process.exitCode = 1;
