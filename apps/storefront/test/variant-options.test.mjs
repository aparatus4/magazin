import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildVariantOptions,
  firstAvailableVariant,
  hasPurchasableVariant,
} from "../src/lib/catalog/variant-options.ts";

const copy = {
  formatPrice: (minor) => `${(minor / 100).toFixed(2)} RON`,
  unavailableLabel: "Not available online",
};

test("an unpriced variant stays in the selector and says why", () => {
  const options = buildVariantOptions(
    [
      { id: "v1", title: "Small", sku: "S", priceMinor: 12000 },
      { id: "v2", title: "Large", sku: "L", priceMinor: null },
    ],
    copy,
  );

  assert.deepEqual(options, [
    { id: "v1", available: true, label: "Small — 120.00 RON" },
    { id: "v2", available: false, label: "Large — Not available online" },
  ]);
  assert.equal(hasPurchasableVariant(options), true);
});

test("a zero price is unavailable too, not free", () => {
  const options = buildVariantOptions(
    [{ id: "v1", title: null, sku: "FORM-1", priceMinor: 0 }],
    copy,
  );

  // The sku is the name when the variant carries no title.
  assert.equal(options[0].available, false);
  assert.equal(options[0].label, "FORM-1 — Not available online");
  assert.equal(hasPurchasableVariant(options), false);
});

test("the selector lands on the first variant that can be bought", () => {
  const options = buildVariantOptions(
    [
      { id: "v1", title: "Small", sku: null, priceMinor: null },
      { id: "v2", title: "Medium", sku: null, priceMinor: 9000 },
      { id: "v3", title: "Large", sku: null, priceMinor: 12000 },
    ],
    copy,
  );

  assert.equal(firstAvailableVariant(options)?.id, "v2");
});

test("with nothing purchasable the first row is still the fallback", () => {
  const options = buildVariantOptions(
    [
      { id: "v1", title: "Small", sku: null, priceMinor: null },
      { id: "v2", title: "Large", sku: null, priceMinor: null },
    ],
    copy,
  );

  assert.equal(hasPurchasableVariant(options), false);
  assert.equal(firstAvailableVariant(options)?.id, "v1");
  assert.equal(firstAvailableVariant([]), null);
});

test("a nameless variant reads with the em dash the page already uses", () => {
  const options = buildVariantOptions(
    [{ id: "v1", title: null, sku: null, priceMinor: 5000 }],
    copy,
  );

  assert.equal(options[0].label, "— — 50.00 RON");
});
