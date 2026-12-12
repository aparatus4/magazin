/**
 * Visual regression for the pages PLAN.md §8.5 names: home, product, category,
 * portrait, quote, project — at 1440 px and 390 px.
 *
 * How it stays deterministic:
 *   - a frozen clock (the home carousel is the only timer) and CSS animations
 *     disabled for the capture;
 *   - fonts and images awaited before the shot;
 *   - the capture downscaled to 700 px wide, so a sub-pixel text difference is
 *     not a failure and the baselines stay small enough to commit;
 *   - a tolerance: at most 0.2% of pixels may differ by more than 16/255.
 *
 * Baselines live in `scripts/e2e/visual/baseline/` and are the *intended*
 * rendering. Re-record them deliberately after an intended change:
 *
 *     pnpm test:visual -- --update
 *
 * A diff writes `shots/visual/<route>__<viewport>.{actual,diff}.png` so the
 * failure can be looked at rather than guessed at.
 */
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import { chromium } from "playwright-core";

import { resolveChromePath } from "../browser-path.mjs";
import { settle } from "./lib/harness.mjs";

const UPDATE = process.argv.includes("--update");
const BASELINE_DIR = path.resolve("scripts/e2e/visual/baseline");
const ARTIFACT_DIR = path.resolve("shots", "visual");
const MAX_WIDTH = 700;
const TOLERANCE = Number(process.env.E2E_VISUAL_TOLERANCE ?? 0.002);
const PIXEL_DELTA = 16;

/** A fixed instant, so a page that ever reads a clock still captures the same. */
const FIXED_TIME = new Date("2026-01-01T10:00:00.000Z");

const ROUTES = [
  { name: "home", path: "/ro" },
  { name: "product", path: "/ro/products/halo-lamp" },
  { name: "category", path: "/ro/shop/home-living" },
  { name: "portrait", path: "/ro/portrait-studio" },
  { name: "quote", path: "/ro/custom-printing/quote" },
  // The projects page renders what the CMS holds; with no CMS configured it is
  // the designed empty state. Publishing a project is an intended change, so it
  // fails this gate until the baseline is re-recorded — which is the point.
  { name: "projects", path: "/ro/projects" },
];

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 1000 },
  { name: "mobile", width: 390, height: 844 },
];

/** Tallest slice of a page that is compared; see the capture below. */
const CAPTURE_HEIGHT = 2600;

/** A route whose capture hangs is one FAIL, not a dead run. */
const CAPTURE_TIMEOUT_MS = 90_000;

const withTimeout = async (promise, ms, label) => {
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${ms} ms`)),
      ms,
    );
  });

  try {
    return await Promise.race([promise, expired]);
  } finally {
    clearTimeout(timer);
  }
};

await fs.mkdir(BASELINE_DIR, { recursive: true });
await fs.mkdir(ARTIFACT_DIR, { recursive: true });

const results = [];

if (process.argv.includes("--self-test")) {
  await selfTest();
  process.exit(process.exitCode ?? 0);
}

for (const viewport of VIEWPORTS) {
  // A browser per viewport: twelve full-page captures in one process was enough
  // to OOM headless Chromium on this box, and a relaunch costs 300 ms.
  const browser = await chromium.launch({
    executablePath: resolveChromePath(),
    headless: true,
    args: ["--disable-dev-shm-usage"],
  });
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    locale: "ro-RO",
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);

  // Freeze time before the page runs so the hero cannot advance mid-capture.
  await page.clock.install({ time: FIXED_TIME });

  for (const route of ROUTES) {
    const key = `${route.name}__${viewport.name}`;
    const baselinePath = path.join(BASELINE_DIR, `${key}.png`);

    try {
      await withTimeout(
        (async () => {
          await settle(page, route.path);

          // WebGL is not pixel-deterministic here: the canvas paints when the
          // portrait geometry resolves, which varies with SwiftShader timing,
          // and an element capture of a canvas can be blank (PLAN.md §9.10
          // VF-9). The compared surface is therefore the poster and the viewer
          // panels: the live canvas is hidden and the poster forced visible.
          await page.addStyleTag({
            content: [
              ".hero-scene, .viewer__canvas { display: none !important; }",
              ".hero__media .hero__image.is-active { opacity: 1 !important; }",
              // Reveals are choreography, not layout: a band caught mid-fade is
              // a capture race, not a regression.
              ".reveal { opacity: 1 !important; transform: none !important; transition: none !important; }",
            ].join("\n"),
          });

          // The carousel is the only timer on these pages; pausing the clock
          // freezes it. Playwright's own screenshot would then wait on a
          // requestAnimationFrame that cannot fire (the clock owns it), so the
          // capture goes through CDP directly.
          const frozen = await page.evaluate(() => Date.now());
          // A millisecond can pass between the read above and the call below,
          // and pausing "in the past" is an error in Playwright's clock. One
          // second ahead is still a frozen instant (and lets the reveal
          // fallback fire, so no band is captured mid-transition).
          await page.clock.pauseAt(new Date(frozen + 1000));

          // Top of the page only, capped: a 14,000 px home page is 80 MB of
          // canvas in this browser, and the footer is the least likely thing to
          // regress.
          const height = await page.evaluate(
            (cap) => Math.min(document.documentElement.scrollHeight, cap),
            CAPTURE_HEIGHT,
          );
          const { data } = await cdp.send("Page.captureScreenshot", {
            format: "png",
            captureBeyondViewport: true,
            clip: {
              x: 0,
              y: 0,
              width: viewport.width,
              height,
              scale: 1,
            },
          });

          return Buffer.from(data, "base64");
        })(),
        CAPTURE_TIMEOUT_MS,
        `capture ${key}`,
      ).then(async (raw) => {
        const shot = await normalise(page, raw);

        if (UPDATE) {
          await fs.writeFile(baselinePath, shot);
          results.push(["RECORD", key, `${shot.length} bytes`]);
          console.log(`RECORD  ${key}`);
          return;
        }

        if (!existsSync(baselinePath)) {
          throw new Error("no baseline: run pnpm test:visual -- --update");
        }

        const baseline = await fs.readFile(baselinePath);
        const diff = await compare(page, baseline, shot);

        if (diff.changed) {
          await fs.writeFile(
            path.join(ARTIFACT_DIR, `${key}.actual.png`),
            shot,
          );
          if (diff.diffPng) {
            await fs.writeFile(
              path.join(ARTIFACT_DIR, `${key}.diff.png`),
              diff.diffPng,
            );
          }
        }

        if (diff.sizeMismatch) {
          const message = `size ${diff.baselineSize.join("x")} -> ${diff.actualSize.join("x")}`;
          results.push(["FAIL", key, message]);
          console.log(`FAIL    ${key}  ${message}`);
          return;
        }

        if (diff.ratio > TOLERANCE) {
          const message = `${(diff.ratio * 100).toFixed(2)}% of pixels changed (limit ${(TOLERANCE * 100).toFixed(2)}%), box ${diff.box.join(",")}`;
          results.push(["FAIL", key, message]);
          console.log(`FAIL    ${key}  ${message}`);
          return;
        }

        results.push(["PASS", key, `${(diff.ratio * 100).toFixed(3)}%`]);
        console.log(
          `PASS    ${key}  ${(diff.ratio * 100).toFixed(3)}% changed`,
        );
      });
    } catch (error) {
      const detail = String(error?.message ?? error).split("\n")[0];
      results.push(["FAIL", key, detail]);
      console.log(`FAIL    ${key}  ${detail}`);
    } finally {
      // The next route needs a running clock, or its rAF-driven hydration (and
      // settle's frame wait) would never proceed.
      await page.clock.resume().catch(() => {});
    }
  }

  await context.close();
  await browser.close();
}

const failed = results.filter(([status]) => status === "FAIL");
const recorded = results.filter(([status]) => status === "RECORD");
console.log(
  `\nvisual: ${results.length - failed.length}/${results.length} pages match` +
    (recorded.length ? ` (${recorded.length} recorded)` : ""),
);
console.log(`baselines: ${BASELINE_DIR}`);
if (failed.length) {
  console.log(`artifacts: ${ARTIFACT_DIR}`);
  process.exitCode = 1;
}

/**
 * Proves the comparator is not vacuous: two synthetic images with a known
 * number of changed pixels must report that ratio, and identical images must
 * not. Run: `node scripts/e2e/visual.mjs --self-test`.
 */
async function selfTest() {
  const browser = await chromium.launch({
    executablePath: resolveChromePath(),
    headless: true,
    args: ["--disable-dev-shm-usage"],
  });
  const page = await browser.newPage();

  const make = (changedPixels) =>
    page.evaluate((count) => {
      const canvas = document.createElement("canvas");
      canvas.width = 100;
      canvas.height = 100;
      const context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, 100, 100);
      context.fillStyle = "#000000";
      for (let index = 0; index < count; index += 1) {
        context.fillRect(index % 100, Math.floor(index / 100), 1, 1);
      }
      return canvas
        .toDataURL("image/png")
        .replace(/^data:image\/png;base64,/, "");
    }, changedPixels);

  const identical = Buffer.from(await make(0), "base64");
  const twoPercent = Buffer.from(await make(200), "base64");

  const same = await compare(page, identical, identical);
  const drift = await compare(page, identical, twoPercent);

  const checks = [
    [
      "identical images report no change",
      same.changed === false && same.ratio === 0,
    ],
    [
      "200 of 10,000 pixels report 2%",
      drift.changed === true && Math.abs(drift.ratio - 0.02) < 0.0001,
    ],
    [
      "the changed box spans the first two rows",
      drift.box?.[0] === 0 &&
        drift.box?.[1] === 0 &&
        drift.box?.[2] === 99 &&
        drift.box?.[3] === 1,
    ],
    ["a diff image is produced", Buffer.isBuffer(drift.diffPng)],
  ];

  const failed = checks.filter(([, ok]) => !ok);
  for (const [title, ok] of checks)
    console.log(`${ok ? "PASS" : "FAIL"}  ${title}`);
  console.log(
    `\nvisual self-test: ${checks.length - failed.length}/${checks.length}`,
  );
  if (failed.length) process.exitCode = 1;

  await browser.close();
}

/** Downscales a screenshot so text antialiasing noise is not a failure. */
async function normalise(page, buffer) {
  const dataUrl = `data:image/png;base64,${buffer.toString("base64")}`;
  const resized = await page.evaluate(
    async ({ dataUrl, maxWidth }) => {
      const image = await new Promise((resolve, reject) => {
        const element = new Image();
        element.onload = () => resolve(element);
        element.onerror = () => reject(new Error("image decode failed"));
        element.src = dataUrl;
      });
      const scale = Math.min(1, maxWidth / image.width);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(image.width * scale);
      canvas.height = Math.round(image.height * scale);
      const draw = canvas.getContext("2d");
      draw.imageSmoothingQuality = "high";
      draw.drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/png");
    },
    { dataUrl, maxWidth: MAX_WIDTH },
  );

  return Buffer.from(resized.replace(/^data:image\/png;base64,/, ""), "base64");
}

/** Pixel diff in the browser: no image dependency, and it can draw the result. */
async function compare(page, baselineBuffer, actualBuffer) {
  return page
    .evaluate(
      async ({ baseline, actual, pixelDelta, tolerance }) => {
        const load = (src) =>
          new Promise((resolve, reject) => {
            const element = new Image();
            element.onload = () => resolve(element);
            element.onerror = () => reject(new Error("image decode failed"));
            element.src = src;
          });

        const a = await load(`data:image/png;base64,${baseline}`);
        const b = await load(`data:image/png;base64,${actual}`);

        if (a.width !== b.width || a.height !== b.height) {
          return {
            changed: true,
            sizeMismatch: true,
            baselineSize: [a.width, a.height],
            actualSize: [b.width, b.height],
          };
        }

        const canvas = document.createElement("canvas");
        canvas.width = a.width;
        canvas.height = a.height;
        const context = canvas.getContext("2d", { willReadFrequently: true });

        context.drawImage(a, 0, 0);
        const before = context.getImageData(0, 0, a.width, a.height).data;

        context.clearRect(0, 0, a.width, a.height);
        context.drawImage(b, 0, 0);
        const after = context.getImageData(0, 0, a.width, a.height).data;

        const diffCanvas = document.createElement("canvas");
        diffCanvas.width = a.width;
        diffCanvas.height = a.height;
        const diffContext = diffCanvas.getContext("2d");
        const image = diffContext.createImageData(a.width, a.height);
        image.data.set(after);

        let changed = 0;
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -1;
        let maxY = -1;

        for (let index = 0; index < before.length; index += 4) {
          const delta = Math.max(
            Math.abs(before[index] - after[index]),
            Math.abs(before[index + 1] - after[index + 1]),
            Math.abs(before[index + 2] - after[index + 2]),
          );

          if (delta <= pixelDelta) continue;

          changed += 1;
          const pixel = index / 4;
          const x = pixel % a.width;
          const y = (pixel - x) / a.width;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;

          // Fade the pixel towards red so the diff image shows what moved.
          image.data[index] = 220;
          image.data[index + 1] = 40;
          image.data[index + 2] = 40;
        }

        const ratio = changed / (a.width * a.height);
        if (ratio <= tolerance) {
          return { changed: false, ratio };
        }

        diffContext.putImageData(image, 0, 0);

        return {
          changed: true,
          ratio,
          box: [
            minX === Infinity ? -1 : minX,
            minY === Infinity ? -1 : minY,
            maxX,
            maxY,
          ],
          diffPng: diffCanvas.toDataURL("image/png"),
        };
      },
      {
        baseline: baselineBuffer.toString("base64"),
        actual: actualBuffer.toString("base64"),
        pixelDelta: PIXEL_DELTA,
        tolerance: TOLERANCE,
      },
    )
    .then((result) =>
      result.diffPng
        ? {
            ...result,
            diffPng: Buffer.from(
              result.diffPng.replace(/^data:image\/png;base64,/, ""),
              "base64",
            ),
          }
        : result,
    );
}
