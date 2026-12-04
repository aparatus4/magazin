/**
 * Journey 3 (PLAN.md §8.5), the part that exists today: the quote page's file
 * step — a model is read in the browser, drawn, and counted; a file that is
 * empty, unsupported, too large, or unparseable says so instead of pretending.
 *
 * The upload, server-side analysis and price are not on this page yet (by
 * design: the quote route family owns those, and the page copy says so), so
 * this journey proves the client-side intake contract and nothing more.
 *
 * Run: `node scripts/e2e/journeys/quote.mjs`.
 */
import {
  binaryStlCube,
  corruptStl,
  oversizedStl,
  unsupportedFile,
} from "../lib/fixtures.mjs";
import { settle, createSuite, waitFor } from "../lib/harness.mjs";

const suite = await createSuite("quote");
const { page, check } = suite;

const INPUT = "#quote-model-input";
const model = () => page.locator(".model-preview").first();

const choose = async (file) => {
  const remove = page.locator(".quote-start__remove");
  if (await remove.count()) await remove.click();
  await page.locator(INPUT).setInputFiles(file);
  await waitFor(page, ".model-preview");
};

const phase = async () =>
  model().getAttribute("data-preview-phase", { timeout: 20_000 });
const status = async () =>
  (await page.locator(".model-preview__status").innerText()).trim();

await check(
  "the quote page offers a file step and does not promise a quote",
  async () => {
    await settle(page, "/ro/custom-printing/quote");
    await waitFor(page, ".quote-start");

    const hasInput = await page.locator(INPUT).count();
    if (!hasInput) throw new Error("no file input on the quote page");

    const submit = await page
      .locator(".quote-start form button[type=submit]")
      .count();
    if (submit > 0)
      throw new Error("the page renders a submit that would imply an upload");
  },
);

await check("a real mesh is drawn and counted", async () => {
  await choose(binaryStlCube());

  await page
    .locator('.model-preview[data-preview-phase="ready"]')
    .waitFor({ timeout: 45_000 });

  const facts = await page.locator(".model-preview__facts").innerText();
  // Astro formatCount inserts a group separator by locale; 12 triangles stay 12.
  if (!/\b12\b/.test(facts))
    throw new Error(`triangle count missing from "${facts}"`);
  if (!/10/.test(facts)) throw new Error(`extent missing from "${facts}"`);

  const drawn = await model().locator("canvas").count();
  if (!drawn) throw new Error("the preview has no canvas");
});

await check("an unsupported file is refused without parsing it", async () => {
  await choose(unsupportedFile());
  if ((await phase()) !== "skipped")
    throw new Error(`phase was ${await phase()}`);
  const copy = await status();
  if (!/STL, OBJ/.test(copy)) throw new Error(`status was "${copy}"`);
});

await check(
  "a file over the preview ceiling is refused before reading",
  async () => {
    await choose(oversizedStl());
    if ((await phase()) !== "skipped")
      throw new Error(`phase was ${await phase()}`);
    const copy = await status();
    if (!/8 MB/.test(copy)) throw new Error(`status was "${copy}"`);
  },
);

await check(
  "a corrupt mesh fails loudly instead of drawing nothing",
  async () => {
    await choose(corruptStl());

    await page
      .locator('.model-preview[data-preview-phase="failed"]')
      .waitFor({ timeout: 45_000 });
    const copy = await status();
    if (!/\S/.test(copy)) throw new Error("a failed parse showed no message");
  },
);

await check("removing the file returns to the empty step", async () => {
  await page.locator(".quote-start__remove").click();
  await page
    .locator(".model-preview")
    .waitFor({ state: "detached", timeout: 10_000 });

  const file = await page.locator(".quote-start__file").count();
  if (file > 0) throw new Error("the file row stayed after remove");
});

await suite.checkNoConsoleErrors();

const tallies = suite.finish();
await suite.browser.close();
