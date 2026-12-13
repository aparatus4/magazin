import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  humanizeQuoteOption,
  isQuoteId,
  isTerminalQuoteStatus,
  newestQuoteFirst,
  quoteAcceptanceTokens,
  quoteCustomerActions,
  quoteErrorKey,
  quoteStateCopyKey,
  quoteStatusKey,
  quoteStatusTone,
} from "../src/lib/quotes/policy.ts";
import { QUOTE_STATUSES } from "@forma/contracts/quote";

const messages = async (locale) =>
  JSON.parse(
    await readFile(new URL(`../messages/${locale}.json`, import.meta.url), "utf8"),
  );

test("isQuoteId accepts what the API issues and refuses a path segment", () => {
  assert.equal(isQuoteId("quo_01J8Z9"), true);
  assert.equal(isQuoteId("A".repeat(128)), true);
  assert.equal(isQuoteId("A".repeat(129)), false);
  assert.equal(isQuoteId("../store/custom/quotes"), false);
  assert.equal(isQuoteId("quo/1"), false);
  assert.equal(isQuoteId(""), false);
  assert.equal(isQuoteId(null), false);
  assert.equal(isQuoteId(42), false);
});

test("every status has its own copy key and a tone", () => {
  const statusKeys = QUOTE_STATUSES.map((status) => quoteStatusKey(status));
  assert.equal(new Set(statusKeys).size, QUOTE_STATUSES.length);

  for (const status of QUOTE_STATUSES) {
    assert.match(quoteStatusKey(status), /^status[A-Z]/);
    assert.match(quoteStateCopyKey(status), /^state[A-Z].*Copy$/);
    assert.ok(["progress", "attention", "done", "muted"].includes(quoteStatusTone(status)));
  }
});

test("the action set follows the status, not the price", () => {
  assert.deepEqual(quoteCustomerActions({ status: "sent" }), {
    canAccept: true,
    canPay: false,
    isPaid: false,
    isClosed: false,
  });
  assert.deepEqual(quoteCustomerActions({ status: "accepted" }), {
    canAccept: false,
    canPay: true,
    isPaid: false,
    isClosed: false,
  });
  assert.equal(quoteCustomerActions({ status: "converted" }).isPaid, true);

  for (const status of ["expired", "cancelled", "rejected"]) {
    assert.equal(quoteCustomerActions({ status }).isClosed, true, status);
    assert.equal(isTerminalQuoteStatus(status), true, status);
  }

  // A price on a quote the studio has not sent is not an offer to accept.
  assert.equal(quoteCustomerActions({ status: "estimated" }).canAccept, false);
  assert.equal(quoteCustomerActions({ status: "review_required" }).canAccept, false);
});

test("acceptance tokens require both halves of the price", () => {
  const base = {
    status: "sent",
    aggregate_version: 7,
    spec_revision: 3,
    pricing: { total_minor: 1000 },
    pricing_snapshot_sha256: "a".repeat(64),
  };

  assert.deepEqual(quoteAcceptanceTokens(base), {
    expected_aggregate_version: 7,
    accepted_spec_revision: 3,
    snapshot_sha256: "a".repeat(64),
  });

  assert.equal(quoteAcceptanceTokens({ ...base, pricing: null }), null);
  assert.equal(quoteAcceptanceTokens({ ...base, pricing_snapshot_sha256: null }), null);
});

test("option keys are opened up, never translated into a claim", () => {
  assert.equal(humanizeQuoteOption("fdm"), "FDM");
  assert.equal(humanizeQuoteOption("pla"), "PLA");
  assert.equal(humanizeQuoteOption("matte"), "Matte");
  assert.equal(humanizeQuoteOption("3k-resin"), "3K Resin");
  assert.equal(humanizeQuoteOption("pa12_sls"), "PA12 SLS");
});

test("error codes map to copy, and anything unknown is generic", () => {
  assert.equal(quoteErrorKey("PRICE_DRIFT"), "errorPriceDrift");
  assert.equal(quoteErrorKey("QUOTE_EXPIRED"), "errorExpired");
  assert.equal(quoteErrorKey("QUOTE_NOT_FOUND"), "errorNotFound");
  assert.equal(quoteErrorKey("SOMETHING_NEW"), "errorGeneric");
  assert.equal(quoteErrorKey(null), "errorGeneric");
  assert.equal(quoteErrorKey(undefined), "errorGeneric");
});

test("the list is newest first even if the API reorders", () => {
  const rows = [
    { id: "a", created_at: "2026-12-01T10:00:00.000Z" },
    { id: "b", created_at: "2026-12-03T10:00:00.000Z" },
    { id: "c", created_at: "2026-12-02T10:00:00.000Z" },
  ];
  assert.deepEqual(
    newestQuoteFirst(rows).map((row) => row.id),
    ["b", "c", "a"],
  );
  // Pure: the caller's array is untouched.
  assert.deepEqual(rows.map((row) => row.id), ["a", "b", "c"]);
});

test("every key this module can return exists in both locales", async () => {
  const [en, ro] = await Promise.all([messages("en"), messages("ro")]);

  for (const locale of [en, ro]) {
    assert.ok(locale.Quotes, "the Quotes namespace exists");
  }

  const required = new Set(["errorGeneric"]);
  for (const status of QUOTE_STATUSES) {
    required.add(quoteStatusKey(status));
    required.add(quoteStateCopyKey(status));
  }
  for (const code of [
    "QUOTE_NOT_FOUND",
    "QUOTE_EXPIRED",
    "PRICE_DRIFT",
    "QUOTE_STATE_INVALID",
    "PAYMENT_INCOMPLETE",
    "CHECKOUT_ALREADY_COMPLETED",
    "PROVIDER_NOT_CONFIGURED",
    "SHIPPING_OPTION_INVALID",
    "SHIPPING_OPTION_MISSING",
    "SHIPPING_OPTION_REQUIRED",
    "CART_TOTAL_INVALID",
  ]) {
    required.add(quoteErrorKey(code));
  }

  for (const key of required) {
    assert.equal(typeof en.Quotes[key], "string", `en.Quotes.${key}`);
    assert.equal(typeof ro.Quotes[key], "string", `ro.Quotes.${key}`);
    assert.ok(en.Quotes[key].length > 0, `en.Quotes.${key} is not empty`);
    assert.ok(ro.Quotes[key].length > 0, `ro.Quotes.${key} is not empty`);
  }

  // The two locales carry the same key set, so a missing translation is a test
  // failure rather than an English sentence on a Romanian page.
  assert.deepEqual(Object.keys(en.Quotes).sort(), Object.keys(ro.Quotes).sort());
});
