/**
 * Journey 1 (PLAN.md §8.5): browse → product → cart → Stripe test checkout.
 *
 * The proof is an order the storefront can read back: the confirmation page
 * names the order reference, the bag is empty afterwards, and no console error
 * fired along the way. Card data is Stripe's test number; nothing real is
 * charged.
 *
 * Requires a seeded Medusa at :9000 with the Stripe test keys, and the
 * storefront at :3000. Run: `node scripts/e2e/journeys/purchase.mjs`.
 */
import { BASE, settle, createSuite, waitFor } from "../lib/harness.mjs";

const suite = await createSuite("purchase");
const { page, check } = suite;

const PRODUCT = "/ro/products/halo-lamp";
const EMAIL = "e2e.checkout@forma.test";

/** Fills a field the way a person would: focus, type, then let React settle. */
const fill = async (selector, value) => {
  const field = page.locator(selector);
  await field.waitFor({ state: "visible" });
  await field.fill(value);
  await field.blur();
};

await check(
  "the product page offers a priced product and an add-to-bag form",
  async () => {
    await settle(page, PRODUCT);
    const price = await page
      .locator(".product-detail__price, .product-price")
      .first()
      .innerText();
    if (!/RON/.test(price)) throw new Error(`product price was "${price}"`);
    if (!(await page.locator(".add-to-cart button").isVisible())) {
      throw new Error("no add-to-bag button on the product page");
    }
  },
);

await check(
  "adding to the bag lands on the bag with the line item",
  async () => {
    await page.locator(".add-to-cart button").click();
    await page.waitForURL((url) => url.pathname === "/ro/cart", {
      timeout: 30_000,
    });
    // A server-action redirect changes the URL before the destination renders.
    await waitFor(page, ".cart-line");
    await settle(page);

    const lines = await page.locator(".cart-line").count();
    if (lines !== 1) throw new Error(`expected 1 cart line, got ${lines}`);

    const total = await page.locator(".cart-totals__total dd").innerText();
    if (!/RON/.test(total)) throw new Error(`cart total was "${total}"`);

    const vatRow = await page.locator(".cart-totals__rows").innerText();
    if (!/TVA/.test(vatRow))
      throw new Error("the bag does not show the included VAT line");
  },
);

await check("the bag has a path to checkout", async () => {
  const cta = page.locator('.cart-totals a[href$="/checkout"]').first();
  if ((await cta.count()) === 0) {
    throw new Error(
      "the bag has no checkout action: a shopper cannot reach /checkout",
    );
  }
  await cta.click();
  await page.waitForURL((url) => url.pathname === "/ro/checkout", {
    timeout: 30_000,
  });
  await waitFor(page, ".checkout-step");
  await settle(page);
});

await check("checkout renders the three steps with the summary", async () => {
  const steps = await page.locator(".checkout-step").count();
  if (steps !== 3) throw new Error(`expected 3 checkout steps, got ${steps}`);

  const summary = await page
    .locator(".checkout-summary, .cart-totals")
    .first()
    .innerText();
  if (!/RON/.test(summary))
    throw new Error("checkout summary does not show a RON total");
});

await check("saving a Romanian address unlocks delivery", async () => {
  await fill("#checkout-first-name", "E2E");
  await fill("#checkout-last-name", "Verificare");
  await fill("#checkout-email", EMAIL);
  await fill("#checkout-phone", "+40 721 000 000");
  await fill("#checkout-address1", "Strada Verificarii 1");
  await fill("#checkout-city", "București");
  await fill("#checkout-province", "București");
  await fill("#checkout-postal-code", "010101");

  await page.getByRole("button", { name: /Salvează adresa/ }).click();
  await page.waitForURL((url) => url.pathname === "/ro/checkout", {
    timeout: 30_000,
  });
  await waitFor(page, 'input[name="optionId"]');
  await settle(page);

  const notice = await page.locator(".cart-notice").allInnerTexts();
  if (notice.some((text) => /Verifică adresa/.test(text))) {
    throw new Error(`the address was refused: ${notice.join(" | ")}`);
  }

  const options = await page.locator('input[name="optionId"]').count();
  if (options === 0)
    throw new Error("no delivery option appeared after saving the address");
});

await check("choosing delivery unlocks the payment step", async () => {
  await page.getByRole("button", { name: /Alege această livrare/ }).click();
  await page
    .waitForLoadState("networkidle", { timeout: 20_000 })
    .catch(() => {});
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
});

await check(
  "the Stripe element mounts and a test card pays the order",
  async () => {
    await page.getByRole("button", { name: /Introdu datele cardului/ }).click();

    const stripeFrame = page
      .frameLocator('iframe[name^="__privateStripeFrame"]')
      .first();
    const number = stripeFrame.locator('input[name="number"]');
    await number.waitFor({ state: "visible", timeout: 30_000 });
    await number.fill("4242424242424242");
    await stripeFrame.locator('input[name="expiry"]').fill("12 / 30");
    await stripeFrame.locator('input[name="cvc"]').fill("123");

    const pay = page.getByRole("button", { name: /Plătește acum/ });
    await pay.waitFor({ state: "visible" });
    await pay.click();

    await page.waitForURL(
      (url) => url.pathname === "/ro/checkout/confirmation",
      {
        timeout: 90_000,
      },
    );
    await settle(page);
  },
);

await check(
  "the confirmation names the order and the bag is empty",
  async () => {
    const heading = await page.locator("h1").first().innerText();
    if (!/Mulțumim/.test(heading))
      throw new Error(`confirmation heading was "${heading}"`);

    const reference = (
      await page.locator(".checkout-order-ref").innerText()
    ).trim();
    if (!/^order_/.test(reference))
      throw new Error(`order reference was "${reference}"`);

    await settle(page, "/ro/cart");
    const empty = await page.locator(".empty-band").innerText();
    if (!/Coșul este gol/.test(empty))
      throw new Error(`the bag did not empty: ${empty.slice(0, 120)}`);
  },
);

await suite.checkNoConsoleErrors();

console.log(`\norder placed through ${BASE} for ${EMAIL}`);
const tallies = suite.finish();
await suite.browser.close();
