/**
 * Journey 2, the half that exists (PLAN.md §8.5): a signed-in customer writes a
 * portrait brief and uploads a real photograph through the private pipeline.
 *
 * What this proves that nothing else does: the browser path from the brief form
 * to a finalised object in the staging bucket — intent → presigned PUT (with the
 * intent token in `x-amz-meta-intent`) → finalize against the real gateway — and
 * that the commission page then lists the file. The 2026-12-02 evidence for this
 * pipeline was an in-process probe; this is the same path driven by a browser.
 *
 * What it deliberately does **not** prove, and says so at the end: the photo
 * reaching `available`. That needs the private-media worker to consume the job,
 * and its env schema refuses the local `http://` gateway (`PLAN.md` §12 B-2), so
 * a finalized asset stops at `processing` here. The staff proof-upload route the
 * journey's last step would need does not exist yet either (B-1).
 *
 * Requires: seeded Medusa at :9000, the storefront at :3000, and the local S3
 * gateway at :9100 (`~/.local/share/forma-dev-storage/start.sh`). Run:
 *
 *     node scripts/e2e/journeys/portrait.mjs
 */
import { BASE, settle, createSuite, waitFor } from "../lib/harness.mjs";

const suite = await createSuite("portrait");
const { page, check } = suite;

const EMAIL = "e2e.portrait@forma.test";
const PASSWORD = "Forma-e2e-portrait-2026";
const PHOTO_NAME = "e2e-portrait.png";

/**
 * The gateway is the one prerequisite whose absence produces a confusing error
 * (a refused PUT inside a browser), so it is checked before the browser opens a
 * page. `curl` answers 403 at `/` — reachable is all this asks.
 */
const gatewayReachable = await fetch("http://127.0.0.1:9100/", {
  signal: AbortSignal.timeout(3_000),
})
  .then(() => true)
  .catch(() => false);

if (!gatewayReachable) {
  console.error(
    "the local storage gateway is not reachable at http://127.0.0.1:9100\n" +
      "start it with ~/.local/share/forma-dev-storage/start.sh (see apps/medusa/DEV-STORAGE.md)",
  );
  await suite.browser.close();
  process.exit(2);
}

/** A real 1×1 PNG: the uploader sends bytes, not a fixture marker. */
const PHOTO = {
  name: PHOTO_NAME,
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  ),
};

/** Fills a field the way a person would: focus, type, then let React settle. */
const fill = async (selector, value) => {
  const field = page.locator(selector);
  await field.waitFor({ state: "visible" });
  await field.fill(value);
  await field.blur();
};

/**
 * One fixed account, like the signed-in purchase journey: a new throwaway each
 * run would trip the storefront's own `account:register` throttle.
 */
async function signInOrRegister() {
  await settle(page, "/ro/account/register");
  await fill("#account-email", EMAIL);
  await fill("#account-password", PASSWORD);
  await fill("#account-password-confirm", PASSWORD);
  await page.getByRole("button", { name: /Creează contul/ }).click();
  await page.waitForTimeout(3_000);

  if (page.url().includes("/account/register")) {
    await settle(page, "/ro/account/login");
    await fill("#account-email", EMAIL);
    await fill("#account-password", PASSWORD);
    await page.getByRole("button", { name: /Autentifică-te/ }).click();
    await page.waitForURL((url) => !url.pathname.includes("/account/login"), {
      timeout: 60_000,
    });
  }
  await settle(page);
}

const signedIn = await check(
  "the customer is signed in",
  async () => {
    await signInOrRegister();
    await settle(page, "/ro/account");
    if (page.url().includes("/account/login")) {
      throw new Error("the browser is signed out — nothing below could be proven");
    }
  },
  150_000,
);

if (!signedIn) {
  suite.finish();
  await suite.browser.close();
  process.exit(1);
}

await check(
  "the brief is accepted and the page asks for photographs",
  async () => {
    await settle(page, "/ro/portrait-studio/start");

    // The defaults are the real option keys the flow offers; the journey is
    // proving the door, not this month's catalogue of sizes.
    await page.locator("#brief-consent").check();
    await page.getByRole("button", { name: /Trimite detaliile/ }).click();

    // Step two is the uploader: its presence is the server's answer that a
    // commission row now exists for this customer.
    await waitFor(page, "#photo-uploader-input", 60_000);
  },
  120_000,
);

await check(
  "a real photograph reaches the gateway and finalizes",
  async () => {
    await page.locator("#photo-uploader-input").setInputFiles(PHOTO);
    await page.getByRole("button", { name: /^Încarcă$/ }).click();

    // `done` is the uploader's own word for "finalize answered 200"; the row
    // only reaches it after the PUT and the finalize call both succeed.
    await waitFor(page, ".photo-uploader__item--done", 90_000);

    const failed = await page.locator(".photo-uploader__item--error").count();
    if (failed > 0) {
      const text = await page.locator(".photo-uploader").innerText();
      throw new Error(`the uploader reported an error: ${text.slice(0, 300)}`);
    }
  },
  150_000,
);

await check(
  "the commission page lists the photograph by the name the customer chose",
  async () => {
    await page.getByRole("button", { name: /Vezi portretul în cont/ }).click();
    await page.waitForURL(/\/account\/commissions\/[^/?#]+/, { timeout: 60_000 });

    await waitFor(page, ".proof-viewer__photo-name", 30_000);
    const names = await page.locator(".proof-viewer__photo-name").allInnerTexts();
    if (!names.includes(PHOTO_NAME)) {
      throw new Error(
        `the photo list reads ${JSON.stringify(names)} — ${PHOTO_NAME} is not on it`,
      );
    }
  },
  120_000,
);

await suite.checkNoConsoleErrors();

console.log(
  `\nportrait brief and photograph uploaded through ${BASE} for ${EMAIL}` +
    `\nnot covered here: the worker turning the asset \`available\` (PLAN §12 B-2)` +
    ` and the staff proof upload (B-1)`,
);
suite.finish();
await suite.browser.close();
