/**
 * Journey 1b (PLAN.md §8.5): the same purchase, but signed in before the bag.
 *
 * This journey exists because the guest journey passed while signed-in checkout
 * was broken: the address and shipping steps verified Medusa's answer with guest
 * expectations, so a customer whose cart was bound to them at sign-in was
 * refused with `cart_rejected` *after* the address had been saved — and the guest
 * path never exercised that branch. A shop's most valuable customer is the one
 * who signed in, so the regression gate has to be a signed-in purchase.
 *
 * One fixed account, not a new one per run: a throwaway account each time both
 * pollutes the database and trips the storefront's own `account:register`
 * throttle (which is how this journey first failed — a rate limit doing its job).
 * If the account exists the journey signs in; if not it creates it.
 *
 * Requires a seeded Medusa at :9000 with the Stripe test keys, and the
 * storefront at :3000. Run: `node scripts/e2e/journeys/purchase-signed-in.mjs`.
 */
import { BASE, settle, createSuite, waitFor } from "../lib/harness.mjs";

const suite = await createSuite("purchase-signed-in");
const { page, check } = suite;

const PRODUCT = "/ro/products/halo-lamp";
const EMAIL = "e2e.signedin@forma.test";
const PASSWORD = "Forma-e2e-account-2026";

/** Fills a field the way a person would: focus, type, then let React settle. */
const fill = async (selector, value) => {
  const field = page.locator(selector);
  await field.waitFor({ state: "visible" });
  await field.fill(value);
  await field.blur();
};

/** Register when the account is new, sign in when it already exists. */
async function signInOrRegister() {
  await settle(page, "/ro/account/register");
  await fill("#account-email", EMAIL);
  await fill("#account-password", PASSWORD);
  await fill("#account-password-confirm", PASSWORD);
  await page.getByRole("button", { name: /Creează contul/ }).click();
  await page.waitForTimeout(3_000);

  if (page.url().includes("/account/register")) {
    // Either the account already existed (the expected steady state) or the
    // registration form refused for another reason; sign-in settles it either way
    // and the next check proves the session is real.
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
  "the customer is signed in (not a guest run wearing a session)",
  async () => {
    await signInOrRegister();

    // `/account` redirects an anonymous visitor to sign-in, so the orders
    // section can only exist for a real session. Without this, every later check
    // could pass on a guest cart and prove nothing.
    await settle(page, "/ro/account");
    if (page.url().includes("/account/login")) {
      throw new Error("the browser is signed out — this is a guest run");
    }
    await waitFor(page, ".account-orders", 30_000);
  },
  150_000,
);

if (!signedIn) {
  // Every check below asserts a signed-in customer, and on a guest run those same
  // steps pass by design — that is the guest journey. Continuing would print PASS
  // for exactly the regression this journey exists to catch, so stop with the one
  // real failure.
  console.log("\nABORT  the session was never established; the checks below would prove nothing");
  suite.finish();
  await suite.browser.close();
  process.exit(1);
}

await check("adding to the bag lands on the bag, with the cart bound", async () => {
  await settle(page, PRODUCT);
  await page.locator(".add-to-cart button").click();
  await page.waitForURL((url) => url.pathname === "/ro/cart", { timeout: 30_000 });
  await waitFor(page, ".cart-line");
  await settle(page);

  const lines = await page.locator(".cart-line").count();
  if (lines !== 1) throw new Error(`expected 1 cart line, got ${lines}`);
});

await check("the bag has a path to checkout", async () => {
  const cta = page.locator('.cart-totals a[href$="/checkout"]').first();
  if ((await cta.count()) === 0) {
    throw new Error("the bag has no checkout action signed-in");
  }
  await cta.click();
  await page.waitForURL((url) => url.pathname === "/ro/checkout", { timeout: 30_000 });
  await waitFor(page, ".checkout-step");
  await settle(page);
});

await check(
  "saving the address is accepted for a signed-in customer",
  async () => {
    // The regression: this step answered `?checkout=cart_rejected` for every
    // signed-in customer, after Medusa had already stored the address.
    await fill("#checkout-first-name", "E2E");
    await fill("#checkout-last-name", "Autentificat");
    await fill("#checkout-email", EMAIL);
    await fill("#checkout-phone", "+40 721 000 001");
    await fill("#checkout-address1", "Strada Autentificarii 2");
    await fill("#checkout-city", "București");
    await fill("#checkout-province", "București");
    await fill("#checkout-postal-code", "010102");

    await page.getByRole("button", { name: /Salvează adresa/ }).click();
    await page.waitForURL((url) => url.pathname === "/ro/checkout", { timeout: 30_000 });
    await waitFor(page, 'input[name="optionId"]', 30_000);
    await settle(page);

    const notice = await page.locator(".cart-notice").allInnerTexts();
    if (notice.some((text) => /reîmprospătat|Verifică adresa/.test(text))) {
      throw new Error(`the address was refused: ${notice.join(" | ")}`);
    }
    if ((await page.locator('input[name="optionId"]').count()) === 0) {
      throw new Error("no delivery option appeared after saving the address");
    }
  },
  120_000,
);

await check(
  "choosing delivery unlocks the payment step for a signed-in customer",
  async () => {
    await page.getByRole("button", { name: /Alege această livrare/ }).click();
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
    await settle(page);

    const start = page.getByRole("button", { name: /Introdu datele cardului/ });
    await start
      .first()
      .waitFor({ state: "visible", timeout: 20_000 })
      .catch(() => {});
    if ((await start.count()) === 0) {
      const copy = await page.locator(".checkout-step__copy").allInnerTexts();
      throw new Error(`no card step after delivery: ${copy.join(" | ")}`);
    }
  },
  120_000,
);

let orderReference = "";

await check(
  "the Stripe element mounts and a test card pays the order",
  async () => {
    await page.getByRole("button", { name: /Introdu datele cardului/ }).click();

    const stripeFrame = page.frameLocator('iframe[name^="__privateStripeFrame"]').first();
    const number = stripeFrame.locator('input[name="number"]');
    // A dev server compiles the payment route on first hit, and the element is a
    // third-party frame: this is the slowest step in the journey by far.
    await number.waitFor({ state: "visible", timeout: 60_000 });
    await number.fill("4242424242424242");
    await stripeFrame.locator('input[name="expiry"]').fill("12 / 30");
    await stripeFrame.locator('input[name="cvc"]').fill("123");

    const pay = page.getByRole("button", { name: /Plătește acum/ });
    await pay.waitFor({ state: "visible" });
    await pay.click();

    await page.waitForURL((url) => url.pathname === "/ro/checkout/confirmation", {
      timeout: 90_000,
    });
    await settle(page);

    orderReference = (await page.locator(".checkout-order-ref").innerText()).trim();
    if (!/^order_/.test(orderReference)) {
      throw new Error(`order reference was "${orderReference}"`);
    }
  },
  180_000,
);

await check(
  "this order is readable from the signed-in account",
  async () => {
    // The extra proof a guest cannot give: the order is attached to this customer
    // and appears in their history. There is no `/account/orders` index — the
    // history is a section of `/account` — and the row shows the human
    // `display_id`, so the assertion is on the link to the order's own page.
    await settle(page, "/ro/account");
    await waitFor(page, ".account-orders", 30_000);

    const row = page.locator(`.account-orders a[href$="/${orderReference}"]`);
    await row.first().waitFor({ state: "visible", timeout: 30_000 }).catch(() => {
      // Fall through to the explicit failure below, which says what was rendered.
    });
    if ((await row.count()) === 0) {
      const rendered = await page.locator(".account-orders").innerText();
      throw new Error(
        `the account does not list ${orderReference}: ${rendered.slice(0, 200)}`,
      );
    }
  },
  90_000,
);

await suite.checkNoConsoleErrors();

console.log(`\nsigned-in order ${orderReference} placed through ${BASE} for ${EMAIL}`);
suite.finish();
await suite.browser.close();
