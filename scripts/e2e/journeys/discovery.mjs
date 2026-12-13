/**
 * Journeys 4, 5 and 7 (PLAN.md §8.5), plus the keyboard paths:
 *
 *   4. Search → product; the no-results state.
 *   5. CMS project → published page (or the honest empty state when the CMS is
 *      not configured in this environment).
 *   7. Mobile navigation and the mega menu.
 *   8b. A modal's focus: the overlay traps Tab and hands focus back on Escape.
 *
 * Run: `node scripts/e2e/journeys/discovery.mjs`.
 */
import { settle, createSuite, waitFor, waitForPath } from "../lib/harness.mjs";

const suite = await createSuite("discovery");
const { page, check } = suite;

const searchTrigger = page.locator("header button.header-action").first();
const SEARCH_BUTTON_LABEL = async () =>
  (await searchTrigger.getAttribute("aria-label")) ?? "";

const activeLabel = () =>
  page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");

const activeInside = (selector) =>
  page.evaluate((sel) => !!document.activeElement?.closest(sel), selector);

await settle(page, "/ro");

await check(
  "the header search opens a labelled dialog and focuses its field",
  async () => {
    await searchTrigger.click();
    await waitFor(page, '.search-overlay [role="dialog"]');

    const focusedId = await page.evaluate(
      () => document.activeElement?.id ?? "",
    );
    if (focusedId !== "site-search-q")
      throw new Error(`focus landed on "${focusedId}"`);

    const label = await page
      .locator(".search-overlay [role=dialog]")
      .getAttribute("aria-labelledby");
    if (label !== "site-search-title")
      throw new Error(`dialog labelled by "${label}"`);
  },
);

await check(
  "Escape closes the search and returns focus to its trigger",
  async () => {
    const triggerLabel = await SEARCH_BUTTON_LABEL();
    await page.keyboard.press("Escape");
    await page
      .locator(".search-overlay")
      .waitFor({ state: "detached", timeout: 10_000 });

    const focused = await activeLabel();
    if (focused !== triggerLabel)
      throw new Error(`focus returned to "${focused}" not "${triggerLabel}"`);
  },
);

await check("searching from the overlay reaches a product page", async () => {
  await searchTrigger.click();
  await waitFor(page, "#site-search-q");
  await page.locator("#site-search-q").click();

  await page.locator("#site-search-q").fill("vas");
  await page.locator("#site-search-q").press("Enter");
  await waitForPath(page, /\/ro\/search\?q=/, 30_000);
  await waitFor(page, ".shop-grid .product-card");
  await settle(page);

  const cards = await page.locator(".shop-grid .product-card").count();
  if (cards === 0)
    throw new Error("the search page rendered no results for a seeded product");

  const title = (
    await page.locator(".shop-grid .product-card__title").first().innerText()
  ).trim();
  // The card's link is on its media, not its title.
  await page.locator(".shop-grid .product-card a").first().click();
  await waitForPath(page, /\/ro\/products\//, 30_000);
  await waitFor(page, "h1");

  const heading = (await page.locator("h1").first().innerText()).trim();
  if (!heading || !title) throw new Error("the product page has no heading");
});

await check("a search with no results explains itself", async () => {
  await settle(page, "/ro/search?q=zzzze2e");
  const empty = await page.locator(".empty-band").innerText();
  if (!empty.trim()) throw new Error("the no-results state is blank");

  const cards = await page.locator(".product-card").count();
  if (cards !== 0)
    throw new Error(`the no-results page rendered ${cards} products`);
});

await check(
  "the mega menu opens from the keyboard and the panel follows the trigger",
  async () => {
    await settle(page, "/ro");

    const trigger = page.locator(".nav-link--trigger");
    await trigger.focus();
    await page.keyboard.press("Enter");
    await waitFor(page, ".mega");

    const insideNav = await page.evaluate(
      () => !!document.querySelector(".main-nav .mega"),
    );
    if (!insideNav)
      throw new Error(
        "the mega panel renders outside the nav: Tab walks past it",
      );

    await page.keyboard.press("Tab");
    if (!(await activeInside(".mega"))) {
      const where = await page.evaluate(
        () => document.activeElement?.className ?? "",
      );
      throw new Error(`Tab left the open panel for "${where}"`);
    }
  },
);

await check(
  "Escape closes the mega menu and returns focus to its trigger",
  async () => {
    await page.keyboard.press("Escape");
    await page.locator(".mega").waitFor({ state: "detached", timeout: 10_000 });

    const focusedClass = await page.evaluate(
      () => document.activeElement?.className ?? "",
    );
    if (!/nav-link--trigger/.test(focusedClass)) {
      throw new Error(`focus returned to "${focusedClass}"`);
    }
  },
);

await check(
  "the mobile menu is a dialog that traps focus and closes on Escape",
  async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page, "/ro");

    const menuButton = page.locator("button.header-action--menu");
    await menuButton.click();
    await waitFor(page, '#mobile-menu [role="dialog"]');

    if (!(await activeInside("#mobile-menu"))) {
      throw new Error("opening the menu did not move focus into it");
    }

    for (let press = 0; press < 30; press += 1)
      await page.keyboard.press("Tab");
    if (!(await activeInside("#mobile-menu"))) {
      throw new Error(
        "Tab escaped the open menu: the dialog is not a focus trap",
      );
    }

    await page.keyboard.press("Escape");
    await page
      .locator("#mobile-menu")
      .waitFor({ state: "detached", timeout: 10_000 });

    const label = await activeLabel();
    if (!/meniu|menu/i.test(label))
      throw new Error(`focus returned to "${label}"`);
  },
);

await check(
  "the projects page publishes what exists or says it has none",
  async () => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await settle(page, "/ro/projects");

    const heading = (await page.locator("h1").first().innerText()).trim();
    if (!heading) throw new Error("the projects page has no heading");

    const cards = await page.locator(".product-card").count();
    if (cards > 0) {
      await page.locator(".product-card a").first().click();
      await waitForPath(page, /\/ro\/projects\//, 30_000);
      await waitFor(page, "h1");
      const detail = (await page.locator("h1").first().innerText()).trim();
      if (!detail) throw new Error("the project detail page has no heading");
      console.log(`\nprojects: ${cards} published, detail "${detail}" opened`);
      return;
    }

    const empty = await page.locator(".empty-band").innerText();
    if (!empty.trim())
      throw new Error(
        "with no projects the page rendered neither cards nor an empty state",
      );
    console.log(
      "\nprojects: none published in this environment; the empty state rendered",
    );
  },
);

await suite.checkNoConsoleErrors();

const tallies = suite.finish();
await suite.browser.close();
