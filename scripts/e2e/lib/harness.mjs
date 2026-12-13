/**
 * Shared harness for the browser journeys in `scripts/e2e/`.
 *
 * One suite is one browser and one isolated context — its own cart cookie and
 * consent state — plus a `check()` runner that keeps going after a failure, so
 * one broken step does not hide the rest of the journey. The shape is
 * `scripts/shop-e2e.mjs`'s, factored out so every journey reports the same way.
 *
 * The storefront must be addressed as `localhost`, never `127.0.0.1`: Next 16
 * blocks its dev resources on the IP literal, the page never hydrates, and every
 * client-side check then fails for the wrong reason (PLAN.md §1.5).
 */
import { chromium, firefox, webkit } from "playwright-core";

import { resolveChromePath } from "../../browser-path.mjs";
import { webkitLaunchEnv } from "./webkit-deps.mjs";

export const BASE = (
  process.env.E2E_BASE_URL ??
  process.env.SHOP_BASE_URL ??
  "http://localhost:3000"
).replace(/\/$/, "");

/**
 * Engine selection for cross-browser runs. Chromium uses the system Chrome
 * (the checkout journey's Stripe Element is proven there); `firefox` and
 * `webkit` use the Playwright-bundled builds.
 *
 * WebKit needs one host shim on this Arch workstation: Playwright's build is an
 * Ubuntu one, and four soname families it links are absent here (ICU 74,
 * `libxml2.so.2`, flite). `scripts/e2e/lib/webkit-deps.mjs` resolves exactly
 * the sonames the real binary reports missing and preloads them from a
 * user-owned directory — no root, no `apt`, no system change. Run
 * `bash scripts/e2e/install-webkit-deps.sh` once to populate it.
 */
export const ENGINE = (process.env.E2E_BROWSER ?? "chromium").toLowerCase();

if (!["chromium", "firefox", "webkit"].includes(ENGINE)) {
  throw new Error(
    `E2E_BROWSER=${ENGINE} is not runnable here (supported: chromium, firefox, webkit)`,
  );
}

/** Console noise that is not a defect. */
const CONSOLE_NOISE = [
  // React's dev-only hint, printed on every dev page.
  "Download the React DevTools",
];

const firstLine = (error) =>
  String(error?.message ?? error)
    .split("\n")[0]
    .trim();

const withTimeout = async (fn, ms, label) => {
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`step "${label}" timed out after ${ms} ms`)),
      ms,
    );
  });

  try {
    return await Promise.race([fn(), expired]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Creates a suite: launch a browser, open one context/page, and expose the
 * check runner plus the console-error collector.
 */
export async function createSuite(name, { viewport, clockTime } = {}) {
  const browser =
    ENGINE === "firefox"
      ? await firefox.launch({ headless: true })
      : ENGINE === "webkit"
        ? await webkit.launch({ headless: true, env: webkitLaunchEnv() })
        : await chromium.launch({
            executablePath: resolveChromePath(),
            headless: true,
            args: ["--disable-dev-shm-usage"],
          });

  const context = await browser.newContext({
    viewport: viewport ?? { width: 1440, height: 1000 },
    locale: "ro-RO",
  });
  const page = await context.newPage();

  if (clockTime) {
    // A fixed clock keeps a page whose render path never reads the clock, and
    // whose carousel is the only timer, from moving between captures.
    await page.clock.install({ time: clockTime });
  }

  const results = [];
  const consoleErrors = [];
  let currentStep = "start";

  page.on("console", (message) => {
    if (message.type() !== "error") return;
    // The browser's own favicon request has no icon route and is tracked in
    // PLAN.md; filtering by URL is precise, while the message text differs per
    // engine ("status of 404 (Not Found)" in Chrome, "status of 404 ()" on the
    // deployed origin) and once hid a real broken link behind the noise.
    if ((message.location()?.url ?? "").includes("favicon.ico")) return;
    consoleErrors.push(`${currentStep} :: ${message.text()}`);
  });
  page.on("pageerror", (error) => {
    consoleErrors.push(`${currentStep} :: ${String(error)}`);
  });

  const check = async (title, fn, timeout = 60_000) => {
    currentStep = title;
    try {
      await withTimeout(fn, timeout, title);
      results.push(["PASS", title, ""]);
      console.log(`PASS  ${title}`);
      return true;
    } catch (error) {
      const detail = firstLine(error);
      results.push(["FAIL", title, detail]);
      console.log(`FAIL  ${title}\n      ${detail}`);
      return false;
    }
  };

  /** Console errors that are not known noise, attributed to their step. */
  const relevantConsoleErrors = () =>
    consoleErrors.filter(
      (message) => !CONSOLE_NOISE.some((noise) => message.includes(noise)),
    );

  const checkNoConsoleErrors = (title = "no console or hydration errors") =>
    check(title, async () => {
      const relevant = relevantConsoleErrors();
      if (relevant.length) throw new Error(relevant.slice(0, 4).join(" || "));
    });

  /** Prints the tally and sets the process exit code. Returns the counts. */
  const finish = () => {
    const failed = results.filter(([status]) => status === "FAIL");
    console.log(
      `\n${name}: ${results.length - failed.length}/${results.length} checks passed`,
    );
    process.exitCode = failed.length ? 1 : 0;
    return { total: results.length, failed: failed.length };
  };

  return {
    name,
    browser,
    context,
    page,
    check,
    checkNoConsoleErrors,
    finish,
    results,
    consoleErrors,
    setStep: (step) => {
      currentStep = step;
    },
  };
}

/** Waits for a landmark the destination renders, not just its URL. */
export async function waitFor(page, selector, timeout = 20_000) {
  await page.locator(selector).first().waitFor({ state: "visible", timeout });
}

/**
 * Waits for a URL, and when it never arrives says where the page actually went
 * — a bare Playwright timeout says nothing about a wrong destination.
 */
export async function waitForPath(page, matcher, timeout = 30_000) {
  try {
    await page.waitForURL(matcher, { timeout });
  } catch {
    throw new Error(`expected ${matcher} but the page went to ${page.url()}`);
  }
}

/**
 * Loads a path and waits until the page is quiet: navigation done, fonts
 * loaded, every image settled, and React's commit flushed. Without the image
 * wait a screenshot or a computed layout can catch a half-painted page; without
 * the frame wait, reading a list immediately after a client-side navigation can
 * see the previous render.
 */
export async function settle(page, path) {
  if (path)
    await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded" });
  // A dev page can keep one background request alive (HMR reconnect, image
  // prefetch); networkidle is a convenience here, not a gate, so a timeout is
  // not fatal — the render checks below still have to pass.
  await page
    .waitForLoadState("networkidle", { timeout: 20_000 })
    .catch(() => {});

  // Fonts and images, each bounded on the Node side: an image whose request
  // was aborted never fires load *or* error, and an unbounded await there hangs
  // the suite with no output. Eight seconds is longer than any seeded asset.
  //
  // `next/image` ships `loading="lazy"`, so an image below the fold is never
  // requested at all and the wait below would stall for its whole timeout — a
  // full-page capture then shows empty cards. Asking for every image up front
  // is cheap here (the seeded renders are a few hundred KB) and makes a visual
  // baseline show what a reader sees after scrolling.
  await page
    .evaluate(() => {
      for (const image of Array.from(document.images)) {
        if (image.loading === "lazy") image.loading = "eager";
      }
    })
    .catch(() => {});

  await Promise.race([
    page.evaluate(async () => {
      await document.fonts?.ready;
      await Promise.all(
        Array.from(document.images)
          .filter((image) => !image.complete)
          .map(
            (image) =>
              new Promise((resolve) => {
                image.addEventListener("load", resolve, { once: true });
                image.addEventListener("error", resolve, { once: true });
              }),
          ),
      );
    }),
    new Promise((resolve) => setTimeout(resolve, 8_000)),
  ]).catch(() => {});

  await page
    .evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    )
    .catch(() => {});
}

/** Clicks a control by its visible text. */
export const clickText = async (page, text, options = {}) => {
  await page
    .getByText(text, { exact: false, ...options })
    .first()
    .click();
};

/** True when every clause is non-empty; used for compact assertions. */
export const allNonEmpty = (...values) =>
  values.every((value) => Boolean(value?.trim()));
