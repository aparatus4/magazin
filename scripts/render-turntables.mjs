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

const VARIANT = args.variant ?? "portrait";
const FRAMES = Number(args.frames ?? 24);
const BASE = args.base ?? "http://localhost:3000";
// Anchored to this file, not the caller's CWD: Next serves static files from
// apps/storefront/public, and running the script from the repo root must still
// land the frames there.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, "../apps/storefront/public/turntables", VARIANT);
const STEP_PX = Math.round(1047 / FRAMES);

await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: resolveChromePath(),
  headless: true,
  args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--disable-dev-shm-usage"],
});

const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`${BASE}/ro`, { waitUntil: "domcontentloaded", timeout: 90_000 });

// Wait for the study, not just the page.
await page.waitForSelector(".hero-scene.is-ready", { timeout: 45_000 });
await page.waitForTimeout(1200);

// The variant follows the slide; select the requested one through the dots.
const order = ["portrait", "objects", "custom"];
const index = Math.max(0, order.indexOf(VARIANT));
await page.locator(".hero__dot").nth(index).click();
await page.waitForTimeout(2500);

const canvas = page.locator(".hero-scene canvas");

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
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;
await page.mouse.move(cx, cy);
await page.mouse.down();

for (let frame = 0; frame < FRAMES; frame += 1) {
  await page.mouse.move(cx + STEP_PX * (frame + 1), cy, { steps: 1 });
  await page.waitForTimeout(140);
  // CDP only honours omitBackground for PNG — a WebP capture flattens the
  // canvas onto the page colour and bakes a visible rectangle into every
  // frame. So: transparent PNG first, then convert with the alpha intact.
  const name = String(frame).padStart(2, "0");
  const png = path.join(OUT, `${name}.png`);
  const webp = path.join(OUT, `${name}.webp`);
  await writeFile(png, await canvas.screenshot({ omitBackground: true, type: "png" }));
  await run("magick", [png, "-resize", "900x", "-quality", "82", webp]);
  await unlink(png);
  process.stdout.write(`\r${VARIANT}: ${frame + 1}/${FRAMES}`);
}

await page.mouse.up();
await browser.close();
console.log(`\n${VARIANT}: ${FRAMES} frames in ${OUT}`);
