/**
 * `/shop` browser checks against a running storefront and seeded Medusa.
 *
 * Requires: `pnpm --filter @forma/storefront dev` (or a deployment) reachable at
 * SHOP_BASE_URL, a seeded catalogue, and Chrome/Chromium (via CHROME_PATH or the
 * usual install locations). Run with `pnpm test:shop`.
 *
 * The dev server must be addressed as `localhost`, never `127.0.0.1`: Next 16
 * blocks its HMR/dev resources on the IP literal, which leaves the page
 * un-hydrated and makes every client-side check below fail for the wrong reason.
 */
import { chromium } from "playwright-core";
import { resolveChromePath } from "./browser-path.mjs";

const BASE = (process.env.SHOP_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const SHOP = `${BASE}/ro/shop`;

const browser = await chromium.launch({
  executablePath: resolveChromePath(),
  headless: true,
  args: ["--disable-dev-shm-usage"],
});

const results = [];
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const consoleErrors = [];
let currentStep = "start";

page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(`${currentStep} :: ${message.text()}`);
});
page.on("pageerror", (error) => consoleErrors.push(`${currentStep} :: ${String(error)}`));

const check = async (name, fn) => {
  currentStep = name;
  try {
    await fn();
    results.push(["PASS", name, ""]);
  } catch (error) {
    results.push(["FAIL", name, error.message.split("\n")[0]]);
  }
};

const cardTitles = () => page.locator(".product-card__title").allInnerTexts();
const countLine = () => page.locator(".shop-results").innerText();
const robots = async () =>
  (await page.locator('meta[name="robots"]').count())
    ? page.locator('meta[name="robots"]').getAttribute("content")
    : null;

await page.goto(SHOP, { waitUntil: "networkidle" });
await page.waitForSelector(".shop-sort select");

await check("the default page lists the first page of products", async () => {
  const titles = await cardTitles();
  if (titles.length !== 12) throw new Error(`expected 12 cards, got ${titles.length}`);
  const line = await countLine();
  if (!line.includes("14")) throw new Error(`count line was ${line}`);
  if ((await robots()) !== null) throw new Error("the default shop page must stay indexable");
});

await check("hydration is live (client navigation keeps page state)", async () => {
  await page.evaluate(() => (window.__probe = "alive"));
  await page.locator(".shop-pagination a", { hasText: "2" }).first().click();
  await page.waitForURL(/page=2/);
  if ((await page.evaluate(() => window.__probe ?? null)) !== "alive") {
    throw new Error("navigation reloaded the document: client runtime not hydrated");
  }
});

await check("page 2 shows the remaining products", async () => {
  const titles = await cardTitles();
  if (titles.length !== 2) throw new Error(`expected 2 cards, got ${titles.length}`);
  const prev = await page.locator('.shop-pagination a[rel="prev"]').getAttribute("href");
  if (prev !== "/ro/shop") throw new Error(`prev href was ${prev}`);
});

await check("sorting by price applies without a page reload", async () => {
  await page.goto(SHOP, { waitUntil: "networkidle" });
  await page.evaluate(() => (window.__probe = "alive"));
  await page.selectOption("#shop-sort", "price-asc");
  await page.waitForURL(/sort=price-asc/);
  if ((await page.evaluate(() => window.__probe ?? null)) !== "alive") {
    throw new Error("sorting reloaded the document");
  }
  const prices = await page.locator(".product-card__price").allInnerTexts();
  const numbers = prices.map((value) => Number(value.replace(/[^\d]/g, ""))).filter((n) => n > 0);
  const sorted = [...numbers].sort((a, b) => a - b);
  if (JSON.stringify(numbers) !== JSON.stringify(sorted)) {
    throw new Error(`prices not ascending: ${prices.join(" | ")}`);
  }
});

await check("unpriced products sort last on the final price page", async () => {
  await page.goto(`${SHOP}?sort=price-asc&page=2`, { waitUntil: "networkidle" });
  const titles = await cardTitles();
  if (titles[titles.length - 1] !== "The Portrait") {
    throw new Error(`last card was ${titles[titles.length - 1]}`);
  }
});

await check("category chips filter and mark the URL noindex", async () => {
  await page.goto(SHOP, { waitUntil: "networkidle" });
  await page.locator(".shop-chip", { hasText: "Casă și living" }).click();
  await page.waitForURL(/category=home/);
  const titles = await cardTitles();
  if (titles.length !== 3) throw new Error(`expected 3 home products, got ${titles.length}`);
  if ((await robots()) !== "noindex, follow") throw new Error(`robots was ${await robots()}`);
});

await check("availability combines with a category", async () => {
  await page.goto(`${SHOP}?availability=ready&category=tech`, { waitUntil: "networkidle" });
  const titles = await cardTitles();
  if (titles.length !== 2) throw new Error(`expected 2 tech ready products, got ${titles}`);
  const active = await page.locator(".shop-chip--active").allInnerTexts();
  if (!active.includes("Tehnologie și hobby") || !active.includes("Gata de livrare")) {
    throw new Error(`active chips were ${active}`);
  }
});

await check("search narrows results and titles the page", async () => {
  await page.goto(SHOP, { waitUntil: "networkidle" });
  await page.fill("#shop-q", "vas");
  await page.locator(".shop-search__submit").click();
  await page.waitForURL(/q=vas/);
  const titles = await cardTitles();
  if (titles.length !== 1 || titles[0] !== "Möbius Vase") throw new Error(`titles ${titles}`);
  const title = await page.title();
  if (!title.includes("Căutare: vas")) throw new Error(`document title was ${title}`);
});

await check("search preserves an active category filter", async () => {
  await page.goto(`${SHOP}?category=home`, { waitUntil: "networkidle" });
  await page.fill("#shop-q", "vas");
  await page.locator(".shop-search__submit").click();
  await page.waitForURL(/q=vas/);
  if (!page.url().includes("category=home")) throw new Error(`URL lost the filter: ${page.url()}`);
});

await check("an empty search shows the search empty state", async () => {
  await page.goto(`${SHOP}?q=zzzz`, { waitUntil: "networkidle" });
  const text = await page.locator(".empty-band p").innerText();
  if (!text.includes("căutării")) throw new Error(`empty copy was ${text}`);
});

await check("clearing filters returns to the full catalogue", async () => {
  await page.goto(`${SHOP}?availability=ready`, { waitUntil: "networkidle" });
  await page.locator(".shop-results-row .link-arrow").click();
  await page.waitForURL(SHOP);
  const titles = await cardTitles();
  if (titles.length !== 12) throw new Error(`expected 12 cards, got ${titles.length}`);
});

await check("a page beyond the end explains itself", async () => {
  await page.goto(`${SHOP}?page=99`, { waitUntil: "networkidle" });
  const text = await page.locator(".empty-band p").innerText();
  if (!text.includes("nu are produse")) throw new Error(`empty copy was ${text}`);
  const link = await page.locator(".empty-band .link-arrow").innerText();
  if (!link.includes("prima pagină")) throw new Error(`link copy was ${link}`);
});

await check("keyboard reaches the filter chips and activates them", async () => {
  await page.goto(SHOP, { waitUntil: "networkidle" });
  await page.locator(".shop-chip").first().focus();
  for (let index = 0; index < 3; index += 1) await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.waitForURL(/category=/);
});

await check("the mobile layout has no horizontal overflow", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${SHOP}?availability=ready`, { waitUntil: "networkidle" });
  const overflow = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  if (overflow.scroll > overflow.client) {
    throw new Error(`overflow ${overflow.scroll} > ${overflow.client}`);
  }
});

await check("the English shop is localized and keeps the same data", async () => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${BASE}/en/shop?sort=title`, { waitUntil: "networkidle" });
  const line = await countLine();
  if (!line.includes("14 products")) throw new Error(`count line was ${line}`);
  const firstChip = await page.locator(".shop-chip").first().innerText();
  if (firstChip !== "All") throw new Error(`first chip was ${firstChip}`);
});

await check("no console or hydration errors", async () => {
  const relevant = consoleErrors.filter(
    (message) =>
      !message.includes("Download the React DevTools") &&
      // The browser's own /favicon.ico request logs a 404; the storefront has no
      // icon route yet and that gap is tracked separately.
      !message.includes("status of 404 (Not Found)"),
  );
  if (relevant.length) throw new Error(relevant.slice(0, 4).join(" || "));
});

const failed = results.filter(([status]) => status === "FAIL");
for (const [status, name, detail] of results) {
  console.log(`${status}  ${name}${detail ? `\n      ${detail}` : ""}`);
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);

await browser.close();
process.exitCode = failed.length ? 1 : 0;
