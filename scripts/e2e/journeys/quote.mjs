/**
 * Journey 3 (PLAN.md §8.5), three parts:
 *
 * 1. **Signed out** — `/ro/custom-printing/quote` says a quote belongs to an
 *    account instead of rendering a file step, and its sign-in control reaches
 *    a real login form. Before 2026-12-11 this journey assumed an anonymous file
 *    input that the quote-start flow (4d4e540) had replaced, and the control it
 *    did not click pointed at `/account/sign-in` — a route that does not exist.
 *
 * 2. **Signed in** — the file step exists again: a model is read in the browser,
 *    drawn and counted; a file that is unsupported, too large or unparseable
 *    says so instead of pretending. The session is created through the real
 *    register form once, then reused by signing in (the register budget is five
 *    attempts an hour, so a repeat run must not create another account).
 *
 * 3. **Upload** (2026-12-13) — the submit the page actually renders is sent: a
 *    quote is created, an upload intent is signed, the bytes are PUT to the
 *    private gateway and finalize measures them. The journey lands on
 *    `/account/quotes/<id>`, where the page has to state what happened and must
 *    not invent a price. It then finds that quote in the owner's list.
 *
 * What this deliberately does **not** prove, and prints at the end: an
 * **estimate**. The engine prices only from a published book, and
 * `QUOTE_PRICING_RULES_JSON` is empty in this checkout (the owner's FDM book is
 * a decision, not a number this suite may invent), so a finalised quote stops at
 * its in-flight state. The check asserts the *honesty* of that state and the
 * absence of a price, which stays true once the book is published: a priced
 * quote must then show a price, and this check accepts either.
 *
 * Requires the local S3 gateway at :9100 for part 3
 * (`~/.local/share/forma-dev-storage/start.sh`, `apps/medusa/DEV-STORAGE.md`).
 * One quote is created per run and left behind, like the purchase journeys'
 * orders. `quote:create` is 5/hour per customer, so repeated runs are bounded by
 * the product's own budget.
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
  "signed in, the quote page offers the menu, the file step and a real submit",
  async () => {
    await settle(page, "/ro/custom-printing/quote");
    await waitFor(page, ".quote-start");

    if (!(await page.locator(INPUT).count()))
      throw new Error("no file input on the signed-in quote page");

    // The menu is the studio's own capabilities document, not a hardcoded list —
    // a page that renders three empty selects would still look like a form.
    const selects = page.locator(".quote-start__options select");
    if ((await selects.count()) !== 3)
      throw new Error(`expected process/material/finish selects, saw ${await selects.count()}`);
    for (let index = 0; index < 3; index += 1) {
      const options = await selects.nth(index).locator("option").count();
      if (options < 1) throw new Error(`select ${index} has no options`);
    }

    /**
     * The 2026-12-04 shape of this check looked for
     * `.quote-start form button[type=submit]` and called any hit a defect. That
     * markup never existed — the component is a div with a `type="button"`
     * control — so the check passed by selector, not by behaviour, for as long
     * as the real upload path went unexercised. A submit is now the correct
     * thing to find; what must be true is that it is disabled until a valid
     * model is chosen.
     */
    const submit = page.locator(".quote-start__submit button");
    if ((await submit.count()) !== 1)
      throw new Error(`expected one submit control, saw ${await submit.count()}`);
    if (!(await submit.isDisabled()))
      throw new Error("the submit is enabled before a model is chosen");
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

/**
 * Part 3 — the upload half (2026-12-13).
 *
 * The page makes three server calls in order (create → upload intent →
 * finalize) and the browser's only job is PUTting the bytes to the signed URL,
 * so the checks prove the chain landed rather than any single response: the
 * redirect to the quote's own page, the honest status the page reports there,
 * no invented price, and the row in the owner's list.
 *
 * The estimate is deliberately **not** asserted: `QUOTE_PRICING_RULES_JSON` is
 * empty in this checkout, so the pipeline stops at its in-flight state. The
 * check accepts a priced quote if a book is published — the rule it enforces is
 * that the price block agrees with the status.
 */
const gatewayUp = await fetch("http://127.0.0.1:9100/", {
  signal: AbortSignal.timeout(3_000),
})
  .then(() => true)
  .catch(() => false);

const IN_FLIGHT = [
  "Încărcare în curs",
  "În verificare",
  "Se citește modelul",
  "Verificare manuală",
];
const PRICED = ["Prețuit", "Așteaptă răspunsul tău"];

let quotePath = null;

await check(
  "a real model is uploaded through create → intent → PUT → finalize",
  async () => {
    if (!gatewayUp) {
      throw new Error(
        "the local storage gateway is not reachable at http://127.0.0.1:9100 — " +
          "start it with ~/.local/share/forma-dev-storage/start.sh",
      );
    }

    await settle(page, "/ro/custom-printing/quote");
    await waitFor(page, ".quote-start");
    await choose(binaryStlCube());
    await page
      .locator('.model-preview[data-preview-phase="ready"]')
      .waitFor({ timeout: 45_000 });

    const submit = page.locator(".quote-start__submit button");
    if (await submit.isDisabled())
      throw new Error("the submit stayed disabled with a valid model chosen");

    await submit.click();
    await waitForPath(page, /\/ro\/account\/quotes\/[^/?#]+$/, 90_000);
    quotePath = new URL(page.url()).pathname;
  },
  120_000,
);

await check(
  "the quote page states what happened to the file and invents no price",
  async () => {
    if (!quotePath) throw new Error("no quote was created, so nothing to read");

    await waitFor(page, ".quote-detail");

    const errorNotice = await page.locator(".cart-notice--error").count();
    if (errorNotice) {
      throw new Error(
        `the quote page rendered an error notice: ${(
          await page.locator(".cart-notice--error").first().innerText()
        ).trim()}`,
      );
    }

    const status = (
      await page.locator(".quote-detail .status-pill").first().innerText()
    ).trim();
    if (![...IN_FLIGHT, ...PRICED].includes(status))
      throw new Error(`unexpected quote status "${status}"`);

    const priceCount = await page.locator(".quote-detail__price").count();
    const priceText = priceCount
      ? (await page.locator(".quote-detail__price").first().innerText()).trim()
      : "";
    const pendingCopy = await page
      .getByText("Atelierul stabilește prețul", { exact: false })
      .count();

    if (IN_FLIGHT.includes(status)) {
      if (priceCount)
        throw new Error(`"${status}" quote shows a price of "${priceText}"`);
      if (!pendingCopy)
        throw new Error(`"${status}" quote does not say the price is pending`);
      console.log(
        `      quote ${status.toLowerCase()} — unpriced, as this checkout has no published price book`,
      );
    } else {
      if (!/RON/.test(priceText))
        throw new Error(`"${status}" quote shows no RON price ("${priceText}")`);
      console.log(`      quote ${status.toLowerCase()} — priced ${priceText}`);
    }
  },
);

await check("the new quote is listed for its owner", async () => {
  if (!quotePath) throw new Error("no quote was created, so nothing to find");
  const id = quotePath.split("/").pop();

  await settle(page, "/ro/account/quotes");
  await waitFor(page, ".commission-list");

  const row = page.locator(`a.commission-row[href*="${id}"]`);
  if (!(await row.count()))
    throw new Error(`the list has no row linking to /account/quotes/${id}`);

  const pill = (await row.first().locator(".status-pill").innerText()).trim();
  if (![...IN_FLIGHT, ...PRICED].includes(pill))
    throw new Error(`the list row reports an unexpected status "${pill}"`);
});

await suite.checkNoConsoleErrors();

const tallies = suite.finish();
await suite.browser.close();
