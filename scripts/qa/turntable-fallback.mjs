#!/usr/bin/env node
/**
 * Proves the hero's no-WebGL path: every slide gets a pre-rendered turntable,
 * not a poster and not a photograph.
 *
 *   node scripts/qa/turntable-fallback.mjs
 *   node scripts/qa/turntable-fallback.mjs --base=http://localhost:3000
 *
 * Why this exists: `hero-3d.tsx` picks a turntable when the device cannot afford
 * the live scene, and the choice is invisible on this workstation — WebGL works
 * here, so a run without this harness exercises the three.js path and proves
 * nothing about the fallback. The context is refused at the source
 * (`HTMLCanvasElement.prototype.getContext`), which is the same condition a
 * blocklisted GPU produces, and the run then asserts per slide that:
 *
 *   - `.hero-scene.turntable.is-ready` mounted and no `<canvas>` came with it;
 *   - the frame it shows belongs to that slide's own study;
 *   - it advances (autoplay) rather than sitting on one frame;
 *   - every frame URL it requested exists (all 200, zero 404s).
 *
 * The last clause is the one that mattered: a slide whose frames were missing
 * kept the *previous* slide's spin and requested `/turntables/vase/00.webp`
 * from the printer's sequence — invisible in a screenshot, fatal on a phone.
 *
 * Read-only: it loads the home page twice (1440 and 390) and never mutates.
 */
import { createSuite } from "../e2e/lib/harness.mjs";

const BASE = (
  process.env.E2E_BASE_URL ??
  process.env.SHOP_BASE_URL ??
  "http://localhost:3000"
).replace(/\/$/, "");

/** The carousel's slide ids, in order, with the study each one shows. */
const SLIDES = [
  { id: "portrait", variant: "portrait" },
  { id: "objects", variant: "vase" },
  { id: "custom", variant: "printer" },
];

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900, refuseWebGL: true },
  { name: "mobile", width: 390, height: 844, refuseWebGL: true },
  // The common case on a real phone: WebGL works, and the fallback comes from
  // the width alone. Proven separately, because a run that only refuses the
  // context never exercises `matchMedia("(min-width: 1200px)")`.
  { name: "mobile-webgl", width: 390, height: 844, refuseWebGL: false },
];

const FRAMES = 24;

/** Null out the context a real device without WebGL would never get. */
const refuseWebGL = () => {
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function getContext(type, ...rest) {
    if (type === "webgl" || type === "webgl2" || type === "experimental-webgl") {
      return null;
    }
    return original.call(this, type, ...rest);
  };
};

let failed = 0;
let total = 0;

for (const viewport of VIEWPORTS) {
  const suite = await createSuite(`turntable fallback (${viewport.name})`, {
    viewport: { width: viewport.width, height: viewport.height },
  });
  const { page } = suite;

  const requested = [];
  const notFound = [];
  page.on("response", (response) => {
    const url = response.url();
    if (url.includes("/turntables/")) {
      requested.push({ url, status: response.status() });
    }
    if (response.status() === 404) notFound.push(url);
  });

  if (viewport.refuseWebGL) await page.addInitScript(refuseWebGL);
  await page.goto(`${BASE}/ro`, { waitUntil: "domcontentloaded", timeout: 90_000 });

  await suite.check(
    viewport.refuseWebGL
      ? "the browser really has no WebGL context"
      : "the browser has WebGL, and the width alone triggers the fallback",
    async () => {
      const hasContext = await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        return Boolean(canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
      });
      if (hasContext === viewport.refuseWebGL) {
        throw new Error(
          viewport.refuseWebGL
            ? "the context override did not take effect"
            : "no WebGL context: this run repeats the refused-context case",
        );
      }
    },
  );

  for (const [index, slide] of SLIDES.entries()) {
    const label = `${slide.id} slide`;

    await suite.check(`${label} serves a full frame set and mounts the spin`, async () => {
      if (index > 0) {
        await page.evaluate((slot) => {
          document.querySelectorAll(".hero__dot")[slot]?.click();
        }, index);
      }

      // The stage keeps `is-ready` from the previous slide while the new study
      // decodes (the class is not reset on a variant change), so waiting for the
      // class alone would pass on the *previous* slide's frames. Wait for this
      // study's own 24 requests instead.
      await waitForFrames(page, requested, slide.variant);

      await page
        .locator(".turntable.is-ready")
        .waitFor({ state: "attached", timeout: 45_000 });

      const state = await page.evaluate(() => {
        const element = document.querySelector(".hero-scene.turntable");
        if (!element) return null;
        return {
          ready: element.classList.contains("is-ready"),
          canvas: element.querySelectorAll("canvas").length,
          src: element.querySelector("img")?.getAttribute("src") ?? "",
        };
      });

      if (!state) throw new Error("no turntable mounted");
      if (!state.ready) throw new Error("the turntable never reached is-ready");
      if (state.canvas > 0) throw new Error("a <canvas> mounted alongside the frames");
      if (!state.src.includes(`/turntables/${slide.variant}/`)) {
        throw new Error(
          `${slide.id} shows "${state.src}" instead of a ${slide.variant} frame`,
        );
      }
    });

    await suite.check(`${label} advances frame by frame`, async () => {
      const first = await frameOf(page);
      await page.waitForTimeout(700);
      const second = await frameOf(page);
      if (first === second) {
        throw new Error(`stuck on ${first}: the sequence is not playing`);
      }
      const step = (Number(second) - Number(first) + FRAMES) % FRAMES;
      if (step < 1 || step > 6) {
        throw new Error(`frames went ${first} → ${second}, which is not a step`);
      }
    });

    await suite.check(`${label} requested only frames that exist`, async () => {
      const bad = requested.filter(
        (entry) => entry.url.includes(`/turntables/${slide.variant}/`) && entry.status !== 200,
      );
      if (bad.length) {
        throw new Error(
          `${bad.length} frame(s) not served: ${bad[0].url} → ${bad[0].status}`,
        );
      }
    });
  }

  await suite.check("no frame request 404s anywhere in the run", async () => {
    if (notFound.length) {
      throw new Error(`${notFound.length} 404s, first: ${notFound[0]}`);
    }
  });

  await suite.checkNoConsoleErrors();

  const { total: suiteTotal, failed: suiteFailed } = suite.finish();
  total += suiteTotal;
  failed += suiteFailed;
  if (suiteFailed) process.exitCode = 1;

  await suite.browser.close();
}

if (failed) process.exitCode = 1;
console.log(`\nturntable fallback: ${total - failed}/${total} checks passed`);
console.log(`base: ${BASE}`);

/**
 * Waits until all 24 frames of a study have been requested. `requested` is
 * collected on the Node side, so this polls rather than awaiting a page event.
 */
async function waitForFrames(page, requested, variant, timeout = 40_000) {
  const started = Date.now();
  for (;;) {
    const seen = new Set(
      requested
        .filter((entry) => entry.url.includes(`/turntables/${variant}/`))
        .map((entry) => entry.url.split("/turntables/")[1]),
    );
    if (seen.size >= FRAMES) return seen;
    if (Date.now() - started > timeout) {
      throw new Error(
        `only ${seen.size} of ${FRAMES} ${variant} frames were requested`,
      );
    }
    await page.waitForTimeout(200);
  }
}

/** The zero-padded frame number the stage is showing. */
async function frameOf(page) {
  const src = await page.evaluate(
    () =>
      document
        .querySelector(".hero-scene.turntable img")
        ?.getAttribute("src") ?? "",
  );
  const match = /(\d{2})\.webp$/.exec(src);
  if (!match) throw new Error(`no frame in "${src}"`);
  return match[1];
}
