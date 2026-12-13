/**
 * Journey 8 (PLAN.md §8.5): the checkout that works without a mouse.
 *
 * A real purchase — product → bag → address → delivery → card → confirmation —
 * driven only by `Tab`, `Shift+Tab`, `Space` and `Enter`. The assertions are
 * about what a keyboard user sees and hears, not about the DOM:
 *
 * - each control is reached in DOM order and paints a focus indicator that the
 *   unfocused state does not (computed outline/box-shadow, not `:focus-visible`);
 * - after a Server Action unlocks a step, focus lands on that step instead of
 *   dropping to `<body>` and making the reader tab the page again;
 * - Shift+Tab always has somewhere to go (no trap) and Escape leaves the one
 *   overlay this path crosses;
 * - the Stripe card fields are entered through the keyboard, and the frame's
 *   limits are reported rather than skipped;
 * - the confirmation announces itself, because a keyboard user who cannot tell
 *   the order succeeded will order twice.
 *
 * Runs in Chromium and Firefox: `E2E_BROWSER=firefox node
 * scripts/e2e/journeys/keyboard.mjs`. Needs the seeded Medusa at :9000 and the
 * storefront at :3000; nothing here talks to a deployed origin.
 */
import { BASE, createSuite, settle, waitFor } from "../lib/harness.mjs";
import {
  activeInfo,
  assertFocusOn,
  assertVisibleRing,
  deepestFocus,
  describeFocus,
  sectionLabel,
  tabUntil,
  typeFocused,
} from "../lib/keyboard.mjs";

const suite = await createSuite("keyboard");
const { page, check } = suite;

const PRODUCT = "/ro/products/halo-lamp";
const EMAIL = `e2e.keyboard.${Date.now()}@forma.test`;
const ADD_BUTTON = '.add-to-cart button[type="submit"]';

/** The address fields in the order the form renders them. */
const ADDRESS = [
  ["#checkout-first-name", "E2E"],
  ["#checkout-last-name", "Tastatura"],
  ["#checkout-email", EMAIL],
  ["#checkout-phone", "+40 721 000 001"],
  ["#checkout-address1", "Strada Tastelor 2"],
  ["#checkout-address2", ""],
  ["#checkout-city", "Bucuresti"],
  ["#checkout-province", "Bucuresti"],
  ["#checkout-postal-code", "010102"],
];

/**
 * The Payment Element's iframe exists before its fields do. A real user waits
 * for the card fields to appear before tabbing into them; this bounds that wait
 * so a Tab pressed against a still-empty frame is not read as "the frame is
 * unreachable".
 */
const waitForStripeField = async (timeout = 30_000) => {
  const deadline = Date.now() + timeout;
  let last = "no Stripe frame";

  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      if (!frame.url().includes("js.stripe.com")) continue;
      const ready = await frame
        .evaluate(() => Boolean(document.querySelector('input[name="number"]')))
        .catch(() => false);
      if (ready) return frame;
      last = frame.url().slice(0, 60);
    }
    await page.waitForTimeout(250);
  }

  throw new Error(`Stripe's card fields never rendered (last frame: ${last})`);
};


await check("Tab starts on the skip link and paints a ring", async () => {
  await settle(page, PRODUCT);
  await page.keyboard.press("Tab");
  await assertFocusOn(page, ".skip-link", "product page, first Tab");
  await assertVisibleRing(page, "product page: the skip link");
});

await check("Escape leaves the mega menu and returns focus to its trigger", async () => {
  await tabUntil(page, "button.nav-link--trigger", {
    label: "the Shop menu trigger",
  });
  await page.keyboard.press("Enter");
  await waitFor(page, "#shop-mega-menu", 10_000);

  const expanded = await page.evaluate(() =>
    document
      .querySelector("button.nav-link--trigger")
      ?.getAttribute("aria-expanded"),
  );
  if (expanded !== "true") {
    throw new Error(`the mega menu did not open: aria-expanded="${expanded}"`);
  }

  await page.keyboard.press("Escape");
  await page
    .locator("#shop-mega-menu")
    .waitFor({ state: "detached", timeout: 10_000 });
  await assertFocusOn(
    page,
    "button.nav-link--trigger",
    "after Escape closed the mega menu",
  );
});

await check("Tab reaches add to cart on the product page, with a ring at every stop", async () => {
  const landed = await tabUntil(page, ADD_BUTTON, {
    label: "the add-to-bag button on the product page",
  });

  const disabled = await page.evaluate(
    (selector) => document.querySelector(selector)?.disabled ?? null,
    ADD_BUTTON,
  );
  if (disabled) {
    throw new Error(
      `the add-to-bag button is disabled, so the product cannot be bought from the keyboard`,
    );
  }

  if (landed.presses > 40) {
    throw new Error(
      `add to bag is ${landed.presses} Tab presses from the Shop trigger — it is buried in the page`,
    );
  }
});

await check("Shift+Tab from add to cart reaches the previous control and Tab returns", async () => {
  const before = await activeInfo(page);

  await page.keyboard.press("Shift+Tab");
  const previous = await activeInfo(page);
  if (previous.body) {
    throw new Error(
      `Shift+Tab from add to bag fell through to <body>: the header or product form traps focus`,
    );
  }
  if (describeFocus(previous) === describeFocus(before)) {
    throw new Error("Shift+Tab did not move focus at all");
  }
  await assertVisibleRing(page, "product page: the control before add to bag");

  await page.keyboard.press("Tab");
  await assertFocusOn(page, ADD_BUTTON, "after Tab returns from the previous control");
});

await check("Space adds the product to the bag", async () => {
  await page.keyboard.press("Space");
  await page.waitForURL((url) => url.pathname === "/ro/cart", {
    timeout: 30_000,
  });
  await waitFor(page, ".cart-line");

  const lines = await page.locator(".cart-line").count();
  if (lines !== 1) {
    throw new Error(`expected 1 line in the bag after Space, found ${lines}`);
  }
});

await check("Tab reaches the bag's checkout action and Enter opens checkout", async () => {
  await tabUntil(page, '.cart-totals a[href$="/checkout"]', {
    label: 'the bag\'s "to checkout" action',
  });
  await page.keyboard.press("Enter");
  await page.waitForURL((url) => url.pathname === "/ro/checkout", {
    timeout: 30_000,
  });
  await waitFor(page, "#checkout-first-name");

  // Firefox keeps the sequential focus point where the previous page's link
  // was, so the first Tab on the new route continues into the footer instead
  // of the form. The skip link is the site's own "start at the main content"
  // affordance; use it rather than clicking.
  await tabUntil(page, ".skip-link", {
    back: true,
    max: 60,
    label: "the skip link after the route change",
  });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
});

await check("every address field is typed in DOM order, each with a ring", async () => {
  await tabUntil(page, "#checkout-first-name", {
    label: "the first address field",
  });

  for (const [selector, value] of ADDRESS) {
    await assertFocusOn(page, selector, "walking the address form by keyboard");
    if (value) await typeFocused(page, value);

    const typed = await page.evaluate(() =>
      document.activeElement instanceof HTMLInputElement
        ? document.activeElement.value
        : null,
    );
    if (typed === null) {
      throw new Error(`${selector}: focus left the field while typing`);
    }
    if (value && typed !== value) {
      throw new Error(`${selector}: typed "${value}" but the field holds "${typed}"`);
    }

    await page.keyboard.press("Tab");
  }
});

await check("Enter saves the address and focus lands on the delivery step", async () => {
  await assertFocusOn(page, ".checkout-form button[type='submit']", "after the last address field");
  await page.keyboard.press("Enter");

  await page
    .locator('input[name="optionId"]')
    .first()
    .waitFor({ state: "visible", timeout: 30_000 });

  await assertFocusOn(
    page,
    "#checkout-step-shipping",
    "after saving the address (a step change that drops focus to <body>)",
  );

  const step = await sectionLabel(page, "#checkout-step-shipping");
  if (!step?.labelled) {
    throw new Error(
      "the delivery step took focus but has no accessible name: a screen reader announces nothing",
    );
  }
  if (!/Livrare/.test(step.labelled)) {
    throw new Error(`the delivery step is named "${step.labelled}", not its heading`);
  }

  const url = await page.evaluate(() => location.pathname + location.search);
  if (url.includes("focus=")) {
    throw new Error(`the focus marker stayed in the URL: ${url}`);
  }
});

await check("Space selects a delivery option and Enter moves focus to payment", async () => {
  await tabUntil(page, 'input[name="optionId"]', {
    label: "the first delivery option",
  });
  await page.keyboard.press("Space");
  const checked = await page.evaluate(
    () => document.querySelector('input[name="optionId"]')?.checked ?? null,
  );
  if (checked !== true) {
    throw new Error("Space did not select the delivery option");
  }

  await tabUntil(page, '#checkout-step-shipping button[type="submit"]', {
    label: 'the "choose this delivery" button',
  });
  await page.keyboard.press("Enter");

  await page
    .getByRole("button", { name: /Introdu datele cardului/ })
    .waitFor({ state: "visible", timeout: 30_000 });
  await assertFocusOn(
    page,
    "#checkout-step-payment",
    "after choosing delivery (a step change that drops focus to <body>)",
  );

  const step = await sectionLabel(page, "#checkout-step-payment");
  if (!step?.labelled) {
    throw new Error("the payment step took focus but has no accessible name");
  }
});

await check("the card form is reachable, and Shift+Tab leaves it", async () => {
  await tabUntil(page, "#checkout-step-payment .stripe-start button", {
    label: 'the "enter card details" button',
  });

  await page.keyboard.press("Shift+Tab");
  const previous = await activeInfo(page);
  if (previous.body) {
    throw new Error(
      "Shift+Tab from the card button fell through to <body>: the payment step traps focus",
    );
  }
  await page.keyboard.press("Tab");
  await assertFocusOn(
    page,
    "#checkout-step-payment .stripe-start button",
    "after Tab returns to the card button",
  );
});

/** Reads one card field's value from whichever frame owns it. */
const cardValue = async (name) => {
  for (const frame of page.frames()) {
    if (!frame.url().includes("js.stripe.com")) continue;
    const value = await frame
      .evaluate((field) => document.querySelector(`input[name="${field}"]`)?.value ?? null, name)
      .catch(() => null);
    if (value !== null) return value;
  }
  return null;
};

/** Polls the deep focus until `name` holds it (or the attempts run out). */
const waitDeepFocus = async (name, attempts = 40) => {
  let read = await deepestFocus(page);
  for (let attempt = 0; attempt < attempts && read.name !== name; attempt++) {
    await page.waitForTimeout(250);
    read = await deepestFocus(page);
  }
  return read;
};

/**
 * Stripe's Payment Element sometimes drops the caret out of its frame after
 * the first keystroke (measured in Chromium when the step was advanced by
 * keyboard). The recovery available to a keyboard user is the keyboard: walk
 * to the frame, enter it, and step back to the card number. Returns the number
 * of Tab presses it cost, or 0 when the frame never focused.
 */
const recoverIntoCardNumber = async () => {
  for (let press = 1; press <= 160; press++) {
    await page.keyboard.press("Tab");
    const onFrame = await page.evaluate(
      () => document.activeElement?.matches?.(".stripe-form iframe") ?? false,
    );
    if (!onFrame) continue;

    await page.keyboard.press("Tab");
    let read = await deepestFocus(page);
    for (let back = 0; back < 4 && read.name !== "number"; back++) {
      await page.keyboard.press("Shift+Tab");
      read = await deepestFocus(page);
    }
    if (read.name === "number") return press;
  }
  return 0;
};

await check("Enter opens the card fields with focus in the card number", async () => {
  await page.keyboard.press("Enter");
  await page.locator(".stripe-form iframe").first().waitFor({
    state: "visible",
    timeout: 30_000,
  });

  // The mount replaces the button, so without a deliberate focus move the
  // reader is dropped on <body>. Stripe's `ready` puts the caret in the card
  // number; wait for the fields, then for that focus to arrive.
  await waitForStripeField();
  await page.waitForTimeout(1_500);
  const landed = await waitDeepFocus("number");

  if (landed.name !== "number") {
    throw new Error(
      `after the card form opened, focus is on ${landed.trail.join(" › ") || "<body>"}, not the card number`,
    );
  }
});

await check("the card fields take keyboard input", async () => {
  const digits = (value) => (value ?? "").replace(/\D/g, "");

  await typeFocused(page, "4242424242424242", 80);
  let number = digits(await cardValue("number"));

  if (number !== "4242424242424242") {
    const presses = await recoverIntoCardNumber();
    if (!presses) {
      throw new Error(
        `the card number stopped at "${number}" after the first keystroke and Tab never reached the frame again`,
      );
    }
    // Recorded, not skipped: this is Stripe's frame, not our markup.
    console.log(
      `NOTE  Stripe dropped the caret after ${number.length} digit(s); the frame was re-entered with ${presses} Tab presses`,
    );
    await page.keyboard.press("Control+a");
    await typeFocused(page, "4242424242424242", 80);
    number = digits(await cardValue("number"));
  }

  if (number !== "4242424242424242") {
    throw new Error(`the card number field holds "${number}" after typing 16 digits`);
  }

  await page.keyboard.press("Tab");
  const expiry = await deepestFocus(page);
  if (expiry.name !== "expiry") {
    throw new Error(
      `Tab from the card number reached ${expiry.trail.join(" › ") || "<body>"}, not the expiry field`,
    );
  }
  // Digits only: the field inserts its own " / ", and typing the separator a
  // second time produced an expiry Stripe then refused at confirmation time.
  await typeFocused(page, "1230", 80);
  const expiryValue = await cardValue("expiry");
  if (!/^12\s*\/\s*30$/.test(expiryValue ?? "")) {
    throw new Error(`the expiry field holds "${expiryValue}" after typing 1230`);
  }

  await page.keyboard.press("Tab");
  const cvc = await deepestFocus(page);
  if (cvc.name !== "cvc") {
    throw new Error(
      `Tab from expiry reached ${cvc.trail.join(" › ") || "<body>"}, not the security code`,
    );
  }
  await typeFocused(page, "123");
  const code = await cardValue("cvc");
  if (code !== "123") {
    throw new Error(`the security code field holds "${code}" after typing`);
  }
});

await check(
  "Tab leaves the card fields for the pay button, and Enter pays",
  async () => {
    await tabUntil(page, '.stripe-form button[type="submit"]', {
      max: 8,
      label: "the pay button after the card fields",
    });

    const pay = await page.evaluate(() => {
      const button = document.querySelector('.stripe-form button[type="submit"]');
      return { disabled: button?.disabled ?? null };
    });
    if (pay.disabled) {
      throw new Error("the pay button is disabled after the card fields were filled");
    }

    await page.keyboard.press("Enter");

    // A refusal from Stripe renders inside the form; poll for either the
    // confirmation or that message, so a failed payment says why instead of
    // reading as a bare timeout.
    const deadline = Date.now() + 90_000;
    let outcome = "timeout";
    while (Date.now() < deadline) {
      if (page.url().includes("/checkout/confirmation")) {
        outcome = "confirmation";
        break;
      }
      const refused = await page
        .locator(".stripe-form [role=alert], .cart-notice[role=alert]")
        .count();
      if (refused > 0) {
        outcome = "refused";
        break;
      }
      await page.waitForTimeout(250);
    }

    if (outcome === "timeout") {
      throw new Error(
        `no confirmation and no refusal 90 s after paying; the page is at ${page.url()}`,
      );
    }

    if (outcome === "refused") {
      const message = await page
        .locator(".stripe-form [role=alert], .cart-notice[role=alert]")
        .first()
        .innerText();
      throw new Error(`the card payment was refused: ${message}`);
    }

    await waitFor(page, "h1.page-hero__title");
  },
  120_000,
);

await check("the confirmation announces itself and is reachable", async () => {
  // The heading is focused on mount; a client-side redirect announces nothing
  // on its own, so this is the difference between "order placed" and "did that
  // work?" for a screen-reader user.
  await page.waitForTimeout(1_000);
  const heading = await activeInfo(page);
  if (heading.tag !== "H1") {
    throw new Error(
      `the confirmation left focus on ${describeFocus(heading)}, not on its heading`,
    );
  }
  if (!/Mulțumim/.test(heading.text)) {
    throw new Error(`the focused heading reads "${heading.text}"`);
  }

  const title = await page.title();
  if (!/Comandă confirmată/.test(title)) {
    throw new Error(`the confirmation's document title is "${title}"`);
  }

  const reference = await page.locator(".checkout-order-ref").innerText();
  if (!/^order_/.test(reference.trim())) {
    throw new Error(`the confirmation order reference reads "${reference}"`);
  }

  await page.keyboard.press("Tab");
  const next = await activeInfo(page);
  if (next.body) {
    throw new Error("the confirmation has nothing focusable after the heading");
  }
  await assertVisibleRing(page, "confirmation: the first control after the heading");
});

await suite.checkNoConsoleErrors();

console.log(`\nkeyboard checkout completed through ${BASE} for ${EMAIL}`);
const tallies = suite.finish();
await suite.browser.close();
void tallies;
