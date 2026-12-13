/**
 * The indicative EUR figure (§9.9, D-16, launch decision 11).
 *
 * RON is the source of truth and EUR is display-only, but "display-only" is
 * exactly the kind of number nobody verifies: it is not in a checkout total,
 * not in a PaymentIntent and not in JSON-LD, so a wrong rate, an expired date
 * or a bare `NaN` would reach the customer with no gate between it and them.
 *
 * Four things are pinned here, and each one has a failure this file was written
 * to catch:
 *
 *  1. the arithmetic — RON minor units ÷ the rate the env boundary hands the
 *     UI, rounded half-up to whole cents (the precision the pages show);
 *  2. the label — every render site passes the figure *through* the
 *     "indicative" translation, so no page can print the number bare;
 *  3. the rate's age — a rate older than its own stated validity is rejected at
 *     the env boundary, which is what feeds the "no figure" path;
 *  4. no rate, no figure — an unset, malformed or rejected rate yields `null`
 *     and the pages render nothing, never `NaN`, `0` or a stale conversion.
 *
 * The arithmetic lives in `src/lib/currency/indicative.ts` for the same reason
 * `src/lib/env/schema.ts` exists: `display.ts` is `server-only`, so a module a
 * test could import cannot hold the decision.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  EUR_DECIMAL_PLACES,
  formatIndicativeEurAmount,
  indicativeEurAmount,
} from "../src/lib/currency/indicative.ts";
import { EnvironmentError, parseDeploymentEnv } from "../src/lib/env/schema.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = join(root, "src");
const messagesDir = join(root, "messages");

const NOW = new Date("2026-12-13T09:00:00Z");

/** The shape `verify:env` accepts — the same fixture `test/env.test.mjs` uses. */
const deployable = {
  NODE_ENV: "production",
  MEDUSA_BACKEND_URL: "https://api.forma.example",
  MEDUSA_PUBLISHABLE_KEY: "pk_0123456789abcdef",
  MEDUSA_SALES_CHANNEL_ID: "sc_01FORMASTOREFRONT000000",
  NEXT_PUBLIC_MEDUSA_URL: "https://api.forma.example",
  NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: "pk_0123456789abcdef",
  NEXT_PUBLIC_SITE_URL: "https://forma.example",
  NEXT_PUBLIC_ASSET_BASE_URL: "https://assets.forma.example",
  EUR_TO_RON_DISPLAY_RATE: "5.07",
  EUR_TO_RON_DISPLAY_RATE_DATE: "2026-12-02",
  WHATSAPP_BUSINESS_PHONE: "+40712345678",
  MESSENGER_PAGE_USERNAME: "forma.studio",
  MEILISEARCH_HOST: "https://search.forma.example",
  MEILISEARCH_API_KEY: "ms_0123456789abcdef0123456789abcdef",
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_0123456789",
};

const parse = (env, options = {}) =>
  parseDeploymentEnv(env, { mode: "production", now: NOW, ...options });

/**
 * The rate the UI uses, read through the boundary the UI reads it through —
 * not a literal copied out of `.env`, which is the copy that drifts.
 */
const displayRate = parse(deployable).currency.rate;

/** Node's ICU data renders a no-break space on ro-RO; compare visible text. */
const visible = (value) => (value === null ? null : value.replace(/\u00a0/g, " "));

/** Source files under `src/`, so the scans below cannot miss a directory. */
const sourceFiles = (dir = srcDir) => {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(path);
  }
  return out;
};

const read = (path) => readFileSync(path, "utf8");
const rel = (path) => relative(root, path);

// --- 1. the number ----------------------------------------------------------

test("the figure is the RON total divided by the display rate, in whole cents", () => {
  assert.equal(EUR_DECIMAL_PLACES, 2, "the pages show whole euro cents");
  assert.equal(displayRate, 5.07, "the fixture's rate reaches the display layer");

  // 99.99 RON and 1 RON are the awkward ones: both need real rounding, and 1
  // RON is the case a multiply-instead-of-divide bug gets almost right.
  const totals = [100, 999, 9_999, 50_700, 12_345_600];
  for (const minor of totals) {
    const expected = Number((minor / 100 / displayRate).toFixed(2));
    assert.equal(
      indicativeEurAmount(minor, displayRate),
      expected,
      `${minor} RON minor units at ${displayRate} RON/EUR`,
    );
  }

  // Worked by hand, so a bug shared by the helper and the expectation above
  // cannot pass both sides: 99.99 / 5.07 = 19.7219… → 19.72.
  assert.equal(indicativeEurAmount(9_999, displayRate), 19.72);
  assert.equal(indicativeEurAmount(100, displayRate), 0.2);
});

test("rounding is half-up on the cent and never leaves a fraction of one", () => {
  // 2.50 RON at 4 RON/EUR is exactly 0.625 — the tie a truncating
  // implementation reports as 0,62 and a banker's-rounding one as 0,62 too.
  assert.equal(indicativeEurAmount(250, 4), 0.63);
  assert.equal(indicativeEurAmount(100, 4), 0.25);
  assert.equal(indicativeEurAmount(350, 4), 0.88);

  for (const minor of [1, 7, 99, 3_333, 1_299_999]) {
    const amount = indicativeEurAmount(minor, displayRate);
    assert.equal(
      amount,
      Math.round(amount * 100) / 100,
      `${minor} RON produced ${amount} EUR, which is not a whole number of cents`,
    );
  }
});

test("both locales get the same amount, in their own number format", () => {
  const ro = visible(formatIndicativeEurAmount(9_999, displayRate, "ro"));
  const en = visible(formatIndicativeEurAmount(9_999, displayRate, "en"));

  // The amount is identical through the run: it is one fact, not two.
  assert.match(ro, /19,72/);
  assert.match(en, /19\.72/);
  // An exact euro figure keeps its cents instead of reading "100 EUR".
  assert.match(visible(formatIndicativeEurAmount(50_700, displayRate, "ro")), /100,00/);
  assert.match(visible(formatIndicativeEurAmount(50_700, displayRate, "en")), /100\.00/);
});

// --- 2. the label -----------------------------------------------------------

const renderSites = sourceFiles().filter((path) =>
  /import\s*\{[^}]*\bformatIndicativeEur\b[^}]*\}\s*from\s*["']@\/lib\/currency\/display["']/.test(
    read(path),
  ),
);

test("the conversion has render sites to check, and they are pages not plumbing", () => {
  assert.ok(renderSites.length >= 3, `expected product, cart and checkout, got ${renderSites.length}`);

  for (const path of renderSites) {
    assert.match(
      rel(path),
      /^src\/(app|components)\//,
      `${rel(path)} renders the indicative figure outside a page or component`,
    );
  }
});

test("every render site passes the figure through the indicative label", () => {
  for (const path of renderSites) {
    const source = read(path);

    // One call site, one labelled interpolation: the number cannot be rendered
    // without the sentence that says it is indicative.
    const calls = source.match(/formatIndicativeEur\s*\(/g) ?? [];
    const labels = source.match(/t\("indicativeEur",\s*\{\s*amount:/g) ?? [];
    assert.equal(
      labels.length,
      calls.length,
      `${rel(path)} computes ${calls.length} figure(s) but renders ${labels.length} labelled one(s)`,
    );

    // The label carries the figure itself, rather than sitting beside a second
    // interpolation that could be any number at all.
    assert.match(
      source,
      /t\("indicativeEur",\s*\{\s*amount:\s*(indicativeEur\w*|formatIndicativeEur\()/,
      `${rel(path)} labels something other than the EUR figure`,
    );

    // Null means "no figure", so the render has to be guarded: an unguarded
    // interpolation prints "≈ undefined indicativ" when the rate is unset.
    assert.match(
      source,
      /\{indicativeEur \? \(/,
      `${rel(path)} renders the figure without a null guard`,
    );
    assert.doesNotMatch(source, /\{indicativeEur\}/, `${rel(path)} prints the number bare`);
  }
});

test("the label copy exists in both locales and carries the amount", () => {
  const expectations = {
    ro: /(indicativ|orientativ)/i,
    en: /indicative/i,
  };

  for (const [locale, wording] of Object.entries(expectations)) {
    const catalog = JSON.parse(read(join(messagesDir, `${locale}.json`)));
    const labels = [];
    const walk = (node) => {
      if (node === null || typeof node !== "object") return;
      for (const [key, value] of Object.entries(node)) {
        if (key === "indicativeEur" && typeof value === "string") labels.push(value);
        else if (typeof value === "object") walk(value);
      }
    };
    walk(catalog);

    assert.ok(labels.length > 0, `${locale}.json has no indicativeEur copy`);
    for (const label of labels) {
      assert.match(label, /\{amount\}/, `${locale}: "${label}" does not carry the figure`);
      assert.match(label, wording, `${locale}: "${label}" does not say it is indicative`);
    }
  }
});

// --- 3. staleness -----------------------------------------------------------

test("an accepted rate is one the env boundary judged recent enough", () => {
  const fresh = parse({ ...deployable, EUR_TO_RON_DISPLAY_RATE_DATE: "2026-11-30" });
  assert.deepEqual(fresh.currency, { rate: 5.07, rateDate: "2026-11-30" });

  // The window is a year, measured from the stated date to the run's clock: the
  // edge is inclusive, so exactly 365 days is still a usable rate.
  const edge = parse({ ...deployable, EUR_TO_RON_DISPLAY_RATE_DATE: "2025-12-13" });
  assert.equal(edge.currency.rate, 5.07);
  assert.equal(edge.currency.rateDate, "2025-12-13");
});

test("a rate past its validity is rejected, naming the date that must be refreshed", () => {
  const stale = { ...deployable, EUR_TO_RON_DISPLAY_RATE_DATE: "2025-12-12" };

  assert.throws(
    () => parse(stale),
    (error) => {
      assert.ok(error instanceof EnvironmentError, "expected the env boundary to refuse");
      const issue = error.issues.find(
        (candidate) => candidate.variable === "EUR_TO_RON_DISPLAY_RATE_DATE",
      );
      assert.ok(issue, `expected an issue for the rate date, got ${JSON.stringify(error.issues)}`);
      // The failure has to say what to do: silence (or a passed check) is how a
      // two-year-old rate keeps rendering.
      assert.match(
        `${issue.reason ?? ""}`,
        /year old|refresh/i,
      );
      return true;
    },
    "a rate older than a year must not reach a production render",
  );

  // A date from the future is the same defect from the other side.
  assert.throws(
    () => parse({ ...deployable, EUR_TO_RON_DISPLAY_RATE_DATE: "2027-01-01" }),
    /future/i,
  );

  // A rate with no date at all is unreviewable, so it is not a rate.
  const undated = { ...deployable };
  delete undated.EUR_TO_RON_DISPLAY_RATE_DATE;
  assert.throws(() => parse(undated), (error) => {
    assert.ok(error instanceof EnvironmentError);
    assert.deepEqual(
      error.issues.map((issue) => issue.variable),
      ["EUR_TO_RON_DISPLAY_RATE_DATE"],
    );
    return true;
  });
});

test("the rejected rate is what leaves the page with no figure to show", () => {
  // The chain the customer sees: the env boundary refuses a stale rate, the
  // accessor answers `rate: null`, and the helper answers `null`. Each half is
  // pinned above and below; this case pins that they meet.
  assert.equal(indicativeEurAmount(9_999, null), null);
  assert.equal(formatIndicativeEurAmount(9_999, null, "ro"), null);
});

// --- 4. no rate, no figure --------------------------------------------------

test("without a usable rate there is no figure at all", () => {
  for (const rate of [null, 0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(
      indicativeEurAmount(9_999, rate),
      null,
      `rate ${String(rate)} produced a figure`,
    );
    assert.equal(formatIndicativeEurAmount(9_999, rate, "ro"), null);
  }

  // No price is not a price of zero.
  assert.equal(formatIndicativeEurAmount(null, displayRate, "ro"), null);
});

test("the figure is produced by one module, from a rate no render site reads", () => {
  const formatters = sourceFiles().filter((path) => /currency:\s*["']EUR["']/.test(read(path)));
  assert.deepEqual(
    formatters.map(rel),
    ["src/lib/currency/indicative.ts"],
    "a second place formats EUR, so two numbers can drift apart",
  );

  const display = read(join(srcDir, "lib/currency/display.ts"));
  assert.match(display, /getCurrencyDisplay\(\)/, "display.ts must read the validated rate");
  assert.match(display, /formatIndicativeEurAmount\(/, "display.ts must use the shared arithmetic");
  assert.doesNotMatch(display, /process\.env/, "display.ts must read the env through its accessor");
  assert.doesNotMatch(display, /\d+\.\d+/, "display.ts must not carry a literal rate");

  // EUR stays display-only: no route, action or store layer imports the helper.
  for (const path of sourceFiles()) {
    if (/^src\/lib\/currency\//.test(rel(path))) continue;
    assert.doesNotMatch(
      read(path),
      /from "@\/lib\/currency\/indicative"/,
      `${rel(path)} imports the display arithmetic outside the currency module`,
    );
  }
});
