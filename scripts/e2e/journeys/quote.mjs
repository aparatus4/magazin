/**
 * Journey 3 (PLAN.md §8.5), two halves:
 *
 * 1. **Signed out** — `/ro/custom-printing/quote` says a quote belongs to an
 *    account instead of rendering a file step, and its sign-in control reaches
 *    a real login page. Before 2026-12-11 this journey assumed an anonymous file
 *    input that the quote-start flow (4d4e540) had replaced, and the control it
 *    did not click pointed at `/account/sign-in` — a route that does not exist.
 *
 * 2. **Signed in** — the file step exists again: a model is read in the browser,
 *    drawn and counted; a file that is unsupported, too large or unparseable
 *    says so instead of pretending. The session is created through the real
 *    register form once, then reused by signing in (the register budget is five
 *    attempts an hour, so a repeat run must not create another account).
 *
 * The upload PUT and the server-side analysis are not on this page yet (they
 * need the private buckets), so this journey proves the client-side intake
 * contract and the account gate, nothing more.
 *
 * Run: `node scripts/e2e/journeys/quote.mjs`.
 */
import {
  binaryStlCube,
  corruptStl,
  oversizedStl,
  unsupportedFile,
} from "../lib/fixtures.mjs";
import { settle, createSuite, waitFor, waitForPath } from "../lib/harness.mjs";

const suite = await createSuite("quote");
const { page, check } = suite;

const INPUT = "#quote-model-input";
const model = () => page.locator(".model-preview").first();

const ACCOUNT = {
  email: "e2e.quote@forma.test",
  password: "FormaE2E!2026",
  firstName: "E2E",
  lastName: "Quote",
};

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
  "signed out, the quote page asks for an account and offers no file step",
  async () => {
    await settle(page, "/ro/custom-printing/quote");
    await waitFor(page, ".quote-start");

    if (await page.locator(INPUT).count())
      throw new Error("the signed-out page rendered a file input");

    const link = page.locator('.quote-start a[href*="account/login"]');
    if (!(await link.count()))
      throw new Error("no sign-in control pointing at /account/login");

    const href = await link.first().getAttribute("href");
    if (!href.includes("next="))
      throw new Error(`the sign-in control loses the return path: ${href}`);
  },
);

await check(
  "the sign-in control reaches the login form, not a 404",
  async () => {
    await page.locator('.quote-start a[href*="account/login"]').first().click();
    await waitForPath(page, /\/ro\/account\/login/);
    await waitFor(page, "#account-email");
  },
);

/**
 * A returning run signs in; the first run against a fresh database registers.
 * `signIn` reports whether it landed, so the fallback is explicit rather than a
 * retry loop that hides which path proved the session.
 */
const signIn = async () => {
  await settle(page, "/ro/account/login");
  await waitFor(page, "#account-email");
  await page.fill("#account-email", ACCOUNT.email);
  await page.fill("#account-password", ACCOUNT.password);
  await page.locator("form.account-form button[type=submit]").click();
  try {
    await waitForPath(page, /\/ro\/account(\?|$)/, 20_000);
    await waitFor(page, ".account-layout", 20_000);
    return true;
  } catch {
    return false;
  }
};

const register = async () => {
  await settle(page, "/ro/account/register");
  await waitFor(page, "#account-email");
  await page.fill("#account-first-name", ACCOUNT.firstName);
  await page.fill("#account-last-name", ACCOUNT.lastName);
  await page.fill("#account-email", ACCOUNT.email);
  await page.fill("#account-password", ACCOUNT.password);
  await page.fill("#account-password-confirm", ACCOUNT.password);
  await page.locator("form.account-form button[type=submit]").click();
  await waitForPath(page, /\/ro\/account(\?|$)/, 30_000);
  await waitFor(page, ".account-layout", 20_000);
};

await check("a session can be established for the file step", async () => {
  const signedIn = await signIn();
  if (signedIn) return;

  // No such account yet (or the sign-in was refused): create it. A refusal for
  // an existing account surfaces here as a registration error, which is the
  // honest failure to report rather than another silent attempt.
  await register();
});

await check(
  "signed in, the quote page offers the file step and no fake submit",
  async () => {
    await settle(page, "/ro/custom-printing/quote");
    await waitFor(page, ".quote-start");

    if (!(await page.locator(INPUT).count()))
      throw new Error("no file input on the signed-in quote page");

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
