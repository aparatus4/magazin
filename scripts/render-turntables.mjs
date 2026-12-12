#!/usr/bin/env node
/**
 * Renders a turntable for one hero study (PLAN.md §9.10 follow-up).
 *
 *   node scripts/render-turntables.mjs --variant=portrait --frames=24
 *
 * It drives the *real* scene in headless Chrome (SwiftShader), rotating the
 * object by synthetic pointer drags, and captures the canvas with a
 * transparent background at each step. The frames are what the <Turntable>
 * component plays on devices where a live WebGL context is too expensive or
 * unavailable.
 *
 * The capture runs on a paused clock, because part of what the scene renders is
 * time: the printer grows its print over a 19 s cycle, so a real-time capture
 * recorded 24 frames of a growing print and a loop that snapped back to an
 * empty bed. Frozen, every frame carries the same print at the same nozzle
 * position, and the only thing that changes between frames is the rotation.
 *
 *   node scripts/render-turntables.mjs --variant=objects --frames=24
 *   node scripts/render-turntables.mjs --variant=custom  --frames=24
 *   node scripts/render-turntables.mjs --variant=custom  --advance-ms=6000
 *
 * Requires `next dev` on :3000 with Medusa up (the hero reads the catalogue).
 */
import { execFile } from "node:child_process";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { chromium } from "playwright-core";

import { resolveChromePath } from "./browser-path.mjs";

const run = promisify(execFile);

const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, "").split("=");
    return [key, rest.join("=")];
  }),
);

/**
 * The carousel names its slides `portrait | objects | custom`, while the scene
 * names the same three studies `portrait | vase | printer` — and the frame
 * directory has to carry the *variant*, because `<Turntable>` builds its URL
 * straight from the slide's variant. So the CLI accepts either name and both
 * land in the same output directory, keyed by variant; no lookup table at
 * runtime, where a mismatch would request frames that do not exist.
 */
const SLIDE_TO_VARIANT = { portrait: "portrait", objects: "vase", custom: "printer" };
const asked = args.variant ?? "portrait";
const VARIANT = SLIDE_TO_VARIANT[asked] ?? asked;
const FRAMES = Number(args.frames ?? 24);
const BASE = args.base ?? "http://localhost:3000";
/** Frame width and WebP quality. A study whose canvas is tall costs more. */
const FRAME_WIDTH = Number(args.width ?? 900);
const QUALITY = Number(args.quality ?? 82);
// Anchored to this file, not the caller's CWD: Next serves static files from
// apps/storefront/public, and running the script from the repo root must still
// land the frames there.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, "../apps/storefront/public/turntables", VARIANT);

await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: resolveChromePath(),
  headless: true,
  args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-dev-shm-usage"],
});

const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
// A fake but freely-running clock: it lets the capture be paused later without
// the page having to survive a clock installed mid-flight.
await page.clock.install();
await page.goto(`${BASE}/ro`, { waitUntil: "domcontentloaded", timeout: 90_000 });

// Wait for the study, not just the page.
await page.waitForSelector(".hero-scene.is-ready", { timeout: 45_000 });
await page.waitForTimeout(1200);

// The variant follows the slide; select the requested one through the dots.
//
// Hover the visual *first*: `pointerenter` sets the carousel's `inspecting`
// state, which clears its 180 ms progress interval. Without that the pauseAt
// below fires one last tick, the progress crosses 1 and the slide advances
// 2 → 0 exactly as the capture starts — which recorded a cross-fade between
// two studies instead of a spin (`hero--custom` → `hero--portrait` at pauseAt).
const canvas = page.locator(".hero-scene canvas");
const hover = await canvas.boundingBox();
if (!hover) throw new Error("The hero canvas has no box; the scene did not mount.");
await page.mouse.move(hover.x + hover.width / 2, hover.y + hover.height / 2);
await page.waitForTimeout(400);

const order = ["portrait", "vase", "printer"];
const index = order.indexOf(VARIANT);
if (index < 0) throw new Error(`Unknown study: ${asked} (use portrait|objects|custom)`);
await page.evaluate((slot) => {
  document.querySelectorAll(".hero__dot")[slot]?.click();
}, index);
await page.waitForTimeout(2500);

// Capturing under the *running* clock bakes the study's own animation into the
// frames: the printer grows its print over a 19 s cycle (`printer.ts`'s
// `update`), so a real-time capture produced 24 frames of a vase growing and a
// loop that snapped back to an empty bed. The clock therefore runs normally
// while the page settles to the slide, then pauses for the whole capture, and
// each step advances it by one frame so the render picks the drag up. Rotation
// comes from the drag alone, at the same ~44 px step the player scrubs with.
const cdp = await page.context().newCDPSession(page);

// Advance the study before freezing, to choose where in its cycle it is caught
// (0 keeps the printer at the start of a print, ~5000 lands mid-print).
if (Number(args["advance-ms"] ?? 0) > 0) {
  await page.clock.runFor(Number(args["advance-ms"]));
}

const frozen = await page.evaluate(() => Date.now());
await page.clock.pauseAt(new Date(frozen + 1000));

// Let the cross-fade finish on the paused clock. The outgoing study is faded
// per rendered frame, not per millisecond, and SwiftShader renders this scene at
// ~7 fps — so a real-time wait left a visible ghost of the previous study in the
// first frames. 1.6 s of clock is ~100 rendered frames, i.e. the outgoing study
// at 1e-5 opacity.
await page.clock.runFor(1600);

// CDP only paints an alpha channel when the compositor's default background is
// transparent, and Playwright's own screenshot waits on a frame the paused
// clock never delivers — so the capture is a CDP clip, not an element shot.
await cdp.send("Emulation.setDefaultBackgroundColorOverride", {
  color: { r: 0, g: 0, b: 0, a: 0 },
});
const scroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));

// Nothing may be painted behind the canvas: the poster, the slide gradient and
// the panel all sit under it, and an element screenshot captures whatever is
// behind. Hiding the document and revealing only the canvas gives the alpha
// channel CDP's omitBackground is supposed to provide.
await page.evaluate(() => {
  document.documentElement.style.background = "transparent";
  document.body.style.background = "transparent";
  document.body.style.visibility = "hidden";
  const element = document.querySelector(".hero-scene canvas");
  if (!element) throw new Error("canvas vanished");
  element.style.visibility = "visible";
  element.style.background = "transparent";
});
await page.waitForTimeout(300);
const box = await canvas.boundingBox();
if (!box) throw new Error("The hero canvas has no box; the scene did not mount.");

// Grab the pointer and rotate in equal steps, capturing after each move.
//
// The pointer step is *not* the same for every study: the scene damps the
// printer's rotation to `pointer.offset * 0.4` (`hero-scene.tsx`), so the same
// 44 px step that turns the bust and the vase through a full 360° in 24 frames
// turns the printer through only ~145° and the loop visibly snaps. Dividing by
// the study's own damping makes every sequence exactly one revolution.
const ROTATION_DAMPING = { portrait: 1, vase: 1, printer: 0.4 };
const DELTA_PER_FRAME = Math.round(1047 / FRAMES / (ROTATION_DAMPING[VARIANT] ?? 1));

const cy = box.y + box.height / 2;
// A drag cannot leave the window, and the printer needs ~2.5× the distance, so
// the revolution is walked in passes: press, drag to the right edge, release,
// return to the left edge and press again. `pointer.offset` accumulates across
// passes, and `pointerdown` zeroes the release velocity, so the passes compose
// one continuous turn.
const startX = box.x + 40;
const rightLimit = Math.min(box.x + box.width, page.viewportSize().width) - 24;
const PASS_FRAMES = Math.max(1, Math.floor((rightLimit - startX) / DELTA_PER_FRAME));

/** Two frames of the paused clock: enough for the drag to be rendered. */
const STEP_MS = 32;

let dragging = false;
let inPass = 0;
for (let frame = 0; frame < FRAMES; frame += 1) {
  if (!dragging) {
    await page.mouse.move(startX, cy);
    await page.mouse.down();
    dragging = true;
    inPass = 0;
  }
  inPass += 1;
  await page.mouse.move(startX + DELTA_PER_FRAME * inPass, cy, { steps: 1 });
  await page.clock.runFor(STEP_MS);
  // CDP only honours omitBackground for PNG — a WebP capture flattens the
  // canvas onto the page colour and bakes a visible rectangle into every
  // frame. So: transparent PNG first, then convert with the alpha intact.
  const name = String(frame).padStart(2, "0");
  const png = path.join(OUT, `${name}.png`);
  const webp = path.join(OUT, `${name}.webp`);
  const shot = await cdp.send("Page.captureScreenshot", {
    format: "png",
    clip: {
      x: box.x + scroll.x,
      y: box.y + scroll.y,
      width: box.width,
      height: box.height,
      scale: 1,
    },
  });
  await writeFile(png, Buffer.from(shot.data, "base64"));
  await run("magick", [
    png,
    "-resize",
    `${FRAME_WIDTH}x`,
    "-quality",
    String(QUALITY),
    webp,
  ]);
  await unlink(png);
  process.stdout.write(`\r${VARIANT}: ${frame + 1}/${FRAMES}`);

  if (inPass >= PASS_FRAMES && frame < FRAMES - 1) {
    await page.mouse.up();
    dragging = false;
  }
}

if (dragging) await page.mouse.up();
await browser.close();
console.log(`\n${VARIANT}: ${FRAMES} frames in ${OUT}`);
