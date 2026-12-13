#!/usr/bin/env node
/**
 * Production-mode Core Web Vitals + initial-JS capture against a live origin.
 *
 *   node scripts/qa/perf-live.mjs --base=https://www.3dprintstudio.ro
 *   node scripts/qa/perf-live.mjs --routes=/ro --width=1440 --height=1000 --runs=2
 *
 * Why this exists: D-66's budgets are stated on a network capture, but the
 * storefront's env gate refuses loopback origins in production mode, so the
 * only place those numbers can be taken is a deployed host. This harness is the
 * read-only instrument for that (PLAN.md §9.10 VF-9's open measurement).
 *
 * Method (D-66, held fixed so runs stay comparable):
 *   - production build on the target origin, nothing else;
 *   - 390 × 844 at DPR 2 (mobile) unless --width/--height/--dpr say otherwise;
 *   - 4× CPU throttle, Slow 4G (150 ms RTT, 1638.4 kbps down, 675 kbps up);
 *   - a fresh browser context and `Network.setCacheDisabled` per run, so every
 *     run is a cold profile;
 *   - the tab is brought to front and its lifecycle is set to `active` — a
 *     hidden tab inflates event timing and stalls rAF (D-66's own trap);
 *   - `--runs` runs per route, reported as the median with min/max spread.
 *
 * What it records: initial JS (wire bytes and a level-9 gzip re-compression of
 * the same bodies, so the number is comparable with both a network capture and
 * the static build sum), LCP + its element, CLS (session windows, recent-input
 * shifts excluded), TBT (long tasks over 50 ms), FCP, TTFB, and the script
 * chunks whose bodies carry a three.js marker — the network-side proof that
 * `three` is not in a route's initial chunks.
 *
 * Read-only: it issues `--runs` page loads per route and never mutates the
 * target.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { chromium } from "playwright-core";

import { resolveChromePath } from "../browser-path.mjs";

const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, "").split("=");
    return [key, rest.join("=")];
  }),
);

const BASE = (args.base ?? process.env.QA_BASE_URL ?? "https://www.3dprintstudio.ro").replace(
  /\/$/,
  "",
);
const ROUTES = (args.routes ?? "/ro,/ro/shop")
  .split(",")
  .map((route) => route.trim())
  .filter(Boolean);
const RUNS = Number(args.runs ?? 5);
const WIDTH = Number(args.width ?? 390);
const HEIGHT = Number(args.height ?? 844);
const DPR = Number(args.dpr ?? 2);
const OUT = args.out ?? path.join(process.cwd(), "docs/qa/last-perf-live.json");
const QUIET_MS = Number(args.quiet ?? 15_000);
const SETTLE_MS = Number(args.settle ?? 2_000);

/** Slow 4G, as Lighthouse defines it (kbps → bytes/s). */
const NETWORK = {
  latency: 150,
  downloadThroughput: Math.round((1638.4 * 1024) / 8),
  uploadThroughput: Math.round((675 * 1024) / 8),
  connectionType: "cellular4g",
};
const CPU_THROTTLE = Number(args.cpu ?? 4);
/**
 * `--network=none` keeps the CPU throttle and drops the link emulation. It is a
 * diagnostic, never a budget run: it separates "the page is heavy on a phone
 * link" from "the page is expensive to execute", which is the difference between
 * a payload fix and a JavaScript fix.
 */
const NETWORK_PROFILE = (args.network ?? "slow4g").toLowerCase();
const THROTTLE_NETWORK = NETWORK_PROFILE !== "none";

/** Budgets (PLAN.md §9.10 VF-9 / docs/visual-fidelity.md). */
const BUDGET = { initialJsKb: 300, cls: 0.1, lcpMs: 2_500 };

/**
 * Markers that only appear inside three.js. Both are strings in the library's
 * own source (`gl_FragColor` in the shader chunks, `WebGLRenderer` in the
 * renderer's diagnostics), so a minified chunk still carries them. The harness
 * proves the marker works by requiring it to appear in the *late* chunk on a
 * wide viewport, where the hero scene mounts.
 */
const THREE_MARKERS = ["gl_FragColor", "WebGLRenderer"];

const COLLECTOR = `(() => {
  const store = { lcp: null, lcpTag: null, lcpSize: 0, lcpCandidates: [], shifts: [], longTasks: [], fcp: null, navigation: null };
  window.__perfCollector = store;
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const time = Math.max(entry.renderTime || 0, entry.loadTime || 0, entry.startTime || 0);
        const el = entry.element;
        const describe = el
          ? el.tagName.toLowerCase() +
            (el.className ? "." + String(el.className).split(/\\s+/)[0] : "") +
            (el.currentSrc || el.src ? " " + String(el.currentSrc || el.src).split("/").pop() : "")
          : null;
        if (store.lcpCandidates.length < 40) {
          store.lcpCandidates.push({ time: Math.round(time), element: describe, size: entry.size || 0 });
        }
        if (time >= (store.lcp || 0)) {
          store.lcp = time;
          store.lcpSize = entry.size || 0;
          store.lcpTag = el
            ? el.tagName.toLowerCase() + (el.className ? "." + String(el.className).split(/\\s+/)[0] : "")
            : null;
        }
      }
    }).observe({ type: "largest-contentful-paint", buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        store.shifts.push({ startTime: e.startTime, value: e.value, hadRecentInput: e.hadRecentInput });
      }
    }).observe({ type: "layout-shift", buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) store.longTasks.push({ startTime: e.startTime, duration: e.duration });
    }).observe({ type: "longtask", buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (e.name === "first-contentful-paint") store.fcp = e.startTime;
    }).observe({ type: "paint", buffered: true });
  } catch {}
  try {
    const nav = performance.getEntriesByType("navigation")[0];
    if (nav) {
      store.navigation = {
        ttfb: nav.responseStart,
        domContentLoaded: nav.domContentLoadedEventEnd,
        loadEventEnd: nav.loadEventEnd,
      };
    }
  } catch {}
})();`;

const headerValue = (headers, name) => {
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() === name) return value;
  }
  return null;
};

/** CLS per the spec: max session window (< 1 s gap, < 5 s span), input shifts dropped. */
function computeCls(shifts) {
  const entries = shifts
    .filter((entry) => !entry.hadRecentInput)
    .sort((a, b) => a.startTime - b.startTime);
  let best = 0;
  let sessionValue = 0;
  let sessionStart = Number.NaN;
  let previous = Number.NaN;
  for (const entry of entries) {
    const continues =
      Number.isFinite(sessionStart) &&
      entry.startTime - previous < 1_000 &&
      entry.startTime - sessionStart < 5_000;
    if (continues) {
      sessionValue += entry.value;
    } else {
      sessionStart = entry.startTime;
      sessionValue = entry.value;
    }
    previous = entry.startTime;
    if (sessionValue > best) best = sessionValue;
  }
  return Number(best.toFixed(4));
}

/** TBT: total time over the 50 ms threshold, during the load + settle window. */
function computeTbt(longTasks) {
  return Math.round(
    longTasks.reduce((sum, task) => sum + Math.max(0, task.duration - 50), 0),
  );
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const round = (value, digits = 1) =>
  value === null || value === undefined || Number.isNaN(value)
    ? null
    : Number(Number(value).toFixed(digits));

async function capture(browser, route) {
  const url = `${BASE}${route}`;
  const context = await browser.newContext({
    viewport: { width: WIDTH, height: HEIGHT },
    deviceScaleFactor: DPR,
    isMobile: WIDTH < 600,
    hasTouch: WIDTH < 600,
    locale: "ro-RO",
    colorScheme: "light",
    reducedMotion: "no-preference",
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);

  await cdp.send("Page.enable");
  await cdp.send("Network.enable");
  await cdp.send("Page.bringToFront").catch(() => {});
  await cdp.send("Page.setWebLifecycleState", { state: "active" }).catch(() => {});
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp.send("Network.setBypassServiceWorker", { bypass: true }).catch(() => {});
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_THROTTLE });
  if (THROTTLE_NETWORK) {
    try {
      await cdp.send("Network.emulateNetworkConditions", { offline: false, ...NETWORK });
    } catch {
      // Newer builds prefer the rule form; keep the same numbers either way.
      await cdp.send("Network.emulateNetworkConditionsByRule", {
        offline: false,
        matchedNetworkConditions: [{ urlPattern: "", ...NETWORK }],
      });
      await cdp.send("Network.overrideNetworkState", { offline: false, ...NETWORK });
    }
  }

  const requests = new Map();
  cdp.on("Network.requestWillBeSent", (event) => {
    if (requests.has(event.requestId)) return;
    requests.set(event.requestId, {
      id: event.requestId,
      url: event.request.url,
      type: event.type,
      startedAt: event.timestamp,
      initiator: event.initiator?.type ?? null,
    });
  });
  cdp.on("Network.responseReceived", (event) => {
    const record = requests.get(event.requestId);
    if (!record) return;
    record.status = event.response.status;
    record.mimeType = event.response.mimeType;
    record.encoding = headerValue(event.response.headers, "content-encoding");
    record.fromDiskCache = Boolean(event.response.fromDiskCache);
    record.fromServiceWorker = Boolean(event.response.fromServiceWorker);
  });
  cdp.on("Network.loadingFinished", (event) => {
    const record = requests.get(event.requestId);
    if (!record) return;
    record.encodedDataLength = event.encodedDataLength;
    record.finishedAt = event.timestamp;
  });
  cdp.on("Network.loadingFailed", (event) => {
    const record = requests.get(event.requestId);
    if (record) record.failed = event.errorText;
  });

  await page.addInitScript(COLLECTOR);

  const startedAt = Date.now();
  await page.goto(url, { waitUntil: "load", timeout: 90_000 });
  const finishedByLoad = new Set(
    [...requests.values()]
      .filter((record) => record.type === "Script" && record.encodedDataLength !== undefined)
      .map((record) => record.id),
  );
  await page.waitForLoadState("networkidle", { timeout: QUIET_MS }).catch(() => {});
  await page.waitForTimeout(SETTLE_MS);
  const wallMs = Date.now() - startedAt;

  const metrics = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    return {
      ...(window.__perfCollector ?? {}),
      navigation: nav
        ? {
            ttfb: nav.responseStart,
            domContentLoaded: nav.domContentLoadedEventEnd,
            loadEventEnd: nav.loadEventEnd,
            transferSize: nav.transferSize,
            encodedBodySize: nav.encodedBodySize,
            decodedBodySize: nav.decodedBodySize,
          }
        : null,
      documentScripts: Array.from(document.scripts)
        .map((script) => script.src)
        .filter((src) => src.includes("/_next/static/chunks/")),
    };
  });

  // Failures are snapshotted before teardown: closing the context aborts
  // whatever is still in flight (the hero's turntable prefetch), and counting
  // those would report the harness's own exit as a broken page.
  const failedBeforeClose = [...requests.values()].filter((record) => record.failed);
  const allRequests = [...requests.values()];

  // Bodies come from the browser's own buffer (no second request), which is
  // what makes a gzip number comparable with the static build sum.
  const scriptBodies = new Map();
  for (const record of allRequests.filter((entry) => entry.type === "Script")) {
    try {
      const body = await cdp.send("Network.getResponseBody", { requestId: record.id });
      const decoded = body.base64Encoded
        ? Buffer.from(body.body, "base64")
        : Buffer.from(body.body, "utf8");
      const text = decoded.toString("latin1");
      scriptBodies.set(record.id, {
        decodedBytes: decoded.byteLength,
        gzipBytes: zlib.gzipSync(decoded, { level: 9 }).byteLength,
        three: THREE_MARKERS.filter((marker) => text.includes(marker)),
      });
    } catch {
      scriptBodies.set(record.id, null);
    }
  }

  await context.close();

  /**
   * The initial bundle is what the route's own HTML loads: the `<script src>`
   * tags the parser met. Next's client router later injects more chunk requests
   * into the page (prefetching other routes' chunks), so "every script request
   * on the page" over-counts a route badly — a DOM snapshot taken after settle
   * named 24 chunks for a document that ships 19. CDP's initiator type
   * separates the two precisely: `parser` is the document, `script` is the
   * router. The counts are printed so the two definitions stay checkable.
   */
  const navStart = Math.min(
    ...[...requests.values()].map((record) => record.startedAt).filter(Number.isFinite),
  );
  const scriptRecords = allRequests.filter((record) => record.type === "Script");
  const initialRecords = [];
  const seenInitial = new Set();
  for (const record of scriptRecords) {
    if (record.initiator !== "parser" || seenInitial.has(record.url)) continue;
    seenInitial.add(record.url);
    initialRecords.push(record);
  }
  const prefetchedRecords = scriptRecords.filter(
    (record) => record.initiator !== "parser" && !seenInitial.has(record.url),
  );

  const initialBytes = { wire: 0, gzip: 0, decoded: 0, missing: 0 };
  for (const record of initialRecords) {
    initialBytes.wire += record.encodedDataLength ?? 0;
    const body = scriptBodies.get(record.id);
    if (!body) {
      initialBytes.missing += 1;
      continue;
    }
    initialBytes.gzip += body.gzipBytes;
    initialBytes.decoded += body.decodedBytes;
  }

  const initialIds = new Set(initialRecords.map((record) => record.id));
  const threeInitial = [];
  const threeLate = [];
  for (const record of allRequests) {
    const body = scriptBodies.get(record.id);
    if (!body || !body.three.length) continue;
    const entry = {
      url: record.url.replace(BASE, ""),
      markers: body.three,
      decodedKb: round(body.decodedBytes / 1024),
    };
    (initialIds.has(record.id) ? threeInitial : threeLate).push(entry);
  }

  const totalTransfer = allRequests.reduce(
    (sum, record) => sum + (record.encodedDataLength ?? 0),
    0,
  );

  const resources = allRequests
    .map((record) => {
      const body = scriptBodies.get(record.id);
      return {
        url: record.url.replace(BASE, ""),
        type: record.type,
        status: record.status ?? null,
        initiator: record.initiator,
        startOffsetMs:
          Number.isFinite(record.startedAt) && Number.isFinite(navStart)
            ? round((record.startedAt - navStart) * 1000, 0)
            : null,
        endOffsetMs:
          Number.isFinite(record.finishedAt) && Number.isFinite(navStart)
            ? round((record.finishedAt - navStart) * 1000, 0)
            : null,
        encodedKb: record.encodedDataLength ? round(record.encodedDataLength / 1024) : null,
        decodedKb: body ? round(body.decodedBytes / 1024) : null,
        gzipKb: body ? round(body.gzipBytes / 1024) : null,
        initialScript: initialIds.has(record.id),
        failed: Boolean(record.failed),
      };
    })
    .sort((a, b) => (b.encodedKb ?? 0) - (a.encodedKb ?? 0));

  const heaviestChunks = initialRecords
    .map((record) => {
      const body = scriptBodies.get(record.id);
      return {
        url: record.url.replace(BASE, ""),
        gzipKb: body ? round(body.gzipBytes / 1024) : null,
        decodedKb: body ? round(body.decodedBytes / 1024) : null,
      };
    })
    .sort((a, b) => (b.gzipKb ?? 0) - (a.gzipKb ?? 0))
    .slice(0, 8);

  return {
    route,
    url,
    wallMs,
    initialJs: {
      wireKb: round(initialBytes.wire / 1024),
      gzipKb: round(initialBytes.gzip / 1024),
      decodedKb: round(initialBytes.decoded / 1024),
      chunks: initialRecords.length,
      bodiesMissing: initialBytes.missing,
      finishedByLoad: finishedByLoad.size,
      domScriptsAtSettle: new Set(metrics?.documentScripts ?? []).size,
      prefetched: {
        chunks: prefetchedRecords.length,
        decodedKb: round(
          prefetchedRecords.reduce(
            (sum, record) => sum + (scriptBodies.get(record.id)?.decodedBytes ?? 0),
            0,
          ) / 1024,
        ),
      },
      encodings: [
        ...new Set(initialRecords.map((record) => record.encoding).filter(Boolean)),
      ],
      heaviest: heaviestChunks,
    },
    lcpMs: round(metrics?.lcp ?? null, 0),
    lcpElement: metrics?.lcpTag ?? null,
    lcpCandidates: metrics?.lcpCandidates ?? [],
    cls: computeCls(metrics?.shifts ?? []),
    tbtMs: computeTbt(metrics?.longTasks ?? []),
    fcpMs: round(metrics?.fcp ?? null, 0),
    ttfbMs: round(metrics?.navigation?.ttfb ?? null, 0),
    domContentLoadedMs: round(metrics?.navigation?.domContentLoaded ?? null, 0),
    loadMs: round(metrics?.navigation?.loadEventEnd ?? null, 0),
    totalTransferKb: round(totalTransfer / 1024),
    requests: allRequests.length,
    failedRequests: failedBeforeClose.length,
    failedDetail: failedBeforeClose.map(
      (record) => `${record.url.replace(BASE, "")} — ${record.failed}`,
    ),
    navigation: metrics?.navigation ?? null,
    /** The hero's frame sequence: how many stills one phone page pull requests. */
    turntables: (() => {
      const frames = resources.filter((resource) => resource.url.includes("/turntables/"));
      const starts = frames.map((frame) => frame.startOffsetMs).filter((v) => v != null);
      return {
        requests: frames.length,
        distinct: new Set(frames.map((frame) => frame.url)).size,
        transferKb: round(frames.reduce((sum, frame) => sum + (frame.encodedKb ?? 0), 0)),
        failed: frames.filter((frame) => frame.failed).length,
        firstStartMs: starts.length ? Math.min(...starts) : null,
        lastStartMs: starts.length ? Math.max(...starts) : null,
      };
    })(),
    /** Discovery order of images — the LCP story is a discovery-order story. */
    images: resources
      .filter((resource) => resource.type === "Image")
      .sort((a, b) => (a.startOffsetMs ?? 0) - (b.startOffsetMs ?? 0))
      .slice(0, 14),
    three: { inInitial: threeInitial, inLate: threeLate },
    resources,
  };
}

const browser = await chromium.launch({ executablePath: resolveChromePath(), headless: true });
const results = [];

try {
  for (const route of ROUTES) {
    const runs = [];
    for (let index = 0; index < RUNS; index += 1) {
      try {
        const run = await capture(browser, route);
        runs.push(run);
        console.log(
          `run ${index + 1}/${RUNS}  ${route}  JS ${run.initialJs.gzipKb ?? "?"} kB gzip` +
            ` (${run.initialJs.wireKb ?? "?"} wire) · LCP ${run.lcpMs} ms · CLS ${run.cls}` +
            ` · TBT ${run.tbtMs} ms · ${run.wallMs} ms wall`,
        );
      } catch (error) {
        const line = String(error?.message ?? error).split("\n")[0];
        console.log(`run ${index + 1}/${RUNS}  ${route}  ERROR ${line}`);
        runs.push({ route, error: line });
      }
    }

    const complete = runs.filter((run) => !run.error);
    const collect = (key) => complete.map((run) => run[key]).filter((v) => v != null);
    const summary = {
      route,
      runs: runs.length,
      failures: runs.length - complete.length,
      median: {
        initialJsGzipKb: round(median(collect("initialJs").map((v) => v.gzipKb)) ?? null),
        initialJsWireKb: round(median(collect("initialJs").map((v) => v.wireKb)) ?? null),
        initialJsDecodedKb: round(median(collect("initialJs").map((v) => v.decodedKb)) ?? null),
        chunks: median(collect("initialJs").map((v) => v.chunks)),
        lcpMs: round(median(collect("lcpMs")) ?? null, 0),
        cls: round(median(collect("cls")) ?? null, 4),
        tbtMs: round(median(collect("tbtMs")) ?? null, 0),
        fcpMs: round(median(collect("fcpMs")) ?? null, 0),
        ttfbMs: round(median(collect("ttfbMs")) ?? null, 0),
        loadMs: round(median(collect("loadMs")) ?? null, 0),
        totalTransferKb: round(median(collect("totalTransferKb")) ?? null),
      },
      spread: {
        initialJsGzipKb: spread(collect("initialJs").map((v) => v.gzipKb)),
        lcpMs: spread(collect("lcpMs")),
        cls: spread(collect("cls")),
      },
      three: {
        inInitial: complete.flatMap((run) => run.three.inInitial),
        inLate: complete.flatMap((run) => run.three.inLate),
      },
      raw: runs,
    };
    results.push(summary);
  }
} finally {
  await browser.close();
}

function spread(values) {
  const clean = values.filter((value) => value != null);
  if (clean.length < 2) return null;
  const middle = median(clean);
  if (!middle) return null;
  const percent = ((Math.max(...clean) - Math.min(...clean)) / middle) * 100;
  return round(percent, 1);
}

const checks = [];
for (const summary of results) {
  const { route, median: med } = summary;
  const gzip = med.initialJsGzipKb;
  const wire = med.initialJsWireKb;
  checks.push({
    route,
    check: "initial JS ≤ 300 kB gzip",
    value: `${gzip} kB gzip / ${wire} kB wire`,
    pass:
      gzip !== null &&
      gzip <= BUDGET.initialJsKb &&
      (wire === null || wire <= BUDGET.initialJsKb),
  });
  checks.push({
    route,
    check: "CLS < 0.1",
    value: String(med.cls),
    pass: med.cls !== null && med.cls < BUDGET.cls,
  });
  checks.push({
    route,
    check: "LCP < 2.5 s",
    value: `${med.lcpMs} ms`,
    pass: med.lcpMs !== null && med.lcpMs < BUDGET.lcpMs,
  });
  checks.push({
    route,
    check: "three absent from initial chunks",
    value: summary.three.inInitial.length
      ? summary.three.inInitial.map((entry) => entry.url).join(", ")
      : "absent",
    pass: summary.three.inInitial.length === 0,
  });
}

const report = {
  base: BASE,
  at: new Date().toISOString(),
  method: {
    viewport: { width: WIDTH, height: HEIGHT, deviceScaleFactor: DPR },
    cpuThrottle: CPU_THROTTLE,
    network: THROTTLE_NETWORK
      ? { ...NETWORK, profile: "Slow 4G (Lighthouse)" }
      : { profile: "none (diagnostic run — not a budget measurement)" },
    runs: RUNS,
    coldCache: "new context + Network.setCacheDisabled per run",
    initialJs:
      "script requests whose CDP initiator is `parser` — the <script src> tags the route's own HTML loads (router-injected prefetches are counted separately). Sized from the response body: gzip = level-9 re-compression, wire = the bytes the browser received",
    cls: "max session window (<1 s gap, <5 s span), shifts with recent input excluded",
    tbt: "sum of (long task duration − 50 ms) over the load + settle window",
    threeMarkers: THREE_MARKERS,
  },
  results,
  checks,
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(report, null, 2));

console.log(`\n${BASE}  ${WIDTH}×${HEIGHT} @${DPR}x · ${CPU_THROTTLE}× CPU · Slow 4G · ${RUNS} runs\n`);
console.log(
  "route        JS gzip  JS wire  chunks   LCP     CLS    TBT    TTFB   load   transfer",
);
for (const summary of results) {
  const med = summary.median;
  console.log(
    `${summary.route.padEnd(12)} ${String(med.initialJsGzipKb).padStart(7)}  ` +
      `${String(med.initialJsWireKb).padStart(7)}  ${String(med.chunks).padStart(6)}  ` +
      `${String(med.lcpMs).padStart(5)}  ${String(med.cls).padStart(5)}  ` +
      `${String(med.tbtMs).padStart(5)}  ${String(med.ttfbMs).padStart(5)}  ` +
      `${String(med.loadMs).padStart(5)}  ${String(med.totalTransferKb).padStart(7)} kB`,
  );
}

console.log("\nbudgets:");
for (const check of checks) {
  console.log(`  ${check.pass ? "PASS" : "MISS"}  ${check.route}  ${check.check} — ${check.value}`);
}

for (const summary of results) {
  const heaviest = summary.raw.find((run) => run.initialJs)?.initialJs;
  if (heaviest?.heaviest?.length) {
    console.log(`\n${summary.route} — heaviest initial chunks (gzip, decoded):`);
    for (const chunk of heaviest.heaviest) {
      console.log(
        `  ${String(chunk.gzipKb).padStart(6)} kB  ${String(chunk.decodedKb).padStart(7)} kB  ${chunk.url}`,
      );
    }
    console.log(
      `  ${heaviest.chunks} chunks in the document — ${heaviest.finishedByLoad} had finished by the load event` +
        (heaviest.bodiesMissing ? `, ${heaviest.bodiesMissing} bodies unavailable` : ""),
    );
  }
  const frames = summary.raw.find((run) => run.turntables)?.turntables;
  if (frames?.requests) {
    console.log(
      `  hero frames: ${frames.requests} requests (${frames.distinct} distinct URLs), ` +
        `${frames.transferKb} kB, ${frames.failed} failed, first start ${frames.firstStartMs} ms, last ${frames.lastStartMs} ms`,
    );
  }
  const failures = summary.raw.find((run) => run.failedDetail?.length)?.failedDetail;
  if (failures?.length) {
    console.log(`\n${summary.route} — failed requests in the first run:`);
    for (const failure of failures) console.log(`  ${failure}`);
  }
}

for (const summary of results) {
  if (summary.three.inInitial.length) {
    console.log(`\nMISS ${summary.route}: three reached the initial chunks —`);
    for (const entry of summary.three.inInitial) console.log(`  ${entry.url}`);
  }
  if (summary.three.inLate.length) {
    console.log(
      `\nnote ${summary.route}: three arrived after the load event (dynamic import), ${summary.three.inLate.length} chunk(s):`,
    );
    for (const entry of summary.three.inLate) {
      console.log(`  ${entry.url} — ${entry.decodedKb} kB — ${entry.markers.join(", ")}`);
    }
  }
}

const failing = checks.filter((check) => !check.pass);
console.log(`\nreport: ${OUT}`);
console.log(
  `${checks.length - failing.length}/${checks.length} budget checks pass` +
    (failing.length
      ? ` — ${failing.map((check) => `${check.route} ${check.check}`).join("; ")}`
      : ""),
);
if (failing.length) process.exitCode = 1;
