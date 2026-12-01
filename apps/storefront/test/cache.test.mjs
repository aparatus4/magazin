import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CATALOG_TAG,
  REGION_TAG,
  categoryTag,
  categoryTags,
  collectTags,
  collectionTag,
  collectionTags,
  isSafeHandle,
  productTag,
  productTags,
} from "../src/lib/medusa/cache-tags.ts";
import {
  MIN_REVALIDATE_SECRET_LENGTH,
  revalidateSecretProblem,
} from "../src/lib/env/schema.ts";
import { revalidateRequestSchema } from "../src/lib/revalidate/schema.ts";
import { SIGNATURE_HEADER, signBody, verifySignature } from "../src/lib/revalidate/signature.ts";

const SECRET = "0123456789abcdef0123456789abcdef";

// --- cache tags ------------------------------------------------------------

test("tags are stable, namespaced strings", () => {
  assert.equal(productTag("arch-bust"), "medusa:product:arch-bust");
  assert.equal(categoryTag("home-living"), "medusa:category:home-living");
  assert.equal(CATALOG_TAG, "medusa:catalog");
  assert.equal(REGION_TAG, "medusa:region");
});

test("tag length stays well inside the 256-character limit", () => {
  const longest = "a".repeat(128);
  assert.ok(productTag(longest).length <= 256);
  assert.ok(categoryTag(longest).length <= 256);
});

test("unsafe handles are rejected instead of producing an unrevalidatable tag", () => {
  for (const handle of ["", "Arch Bust", "arch_bust", "-leading", "ümlaut", "a".repeat(129)]) {
    assert.equal(isSafeHandle(handle), false, `expected ${JSON.stringify(handle)} to be rejected`);
    assert.throws(() => productTag(handle));
    assert.throws(() => categoryTag(handle));
  }
});

test("product and category reads also carry the catalogue tag", () => {
  assert.deepEqual(productTags("arch-bust"), [CATALOG_TAG, "medusa:product:arch-bust"]);
  assert.deepEqual(categoryTags("home"), [CATALOG_TAG, "medusa:category:home"]);
});

test("collectTags dedupes and keeps catalogue-wide tags first", () => {
  const tags = collectTags({
    catalog: true,
    region: true,
    productHandles: ["arch-bust", "arch-bust", "vase"],
    categoryHandles: ["home"],
  });

  assert.deepEqual(tags, [
    CATALOG_TAG,
    REGION_TAG,
    "medusa:product:arch-bust",
    "medusa:product:vase",
    "medusa:category:home",
  ]);
});

test("collectTags throws on an unsafe handle rather than inventing a tag", () => {
  assert.throws(() => collectTags({ productHandles: ["Not A Slug"] }));
});

// --- collections ----------------------------------------------------------

test("collection tags are namespaced and carry the catalogue tag", () => {
  assert.equal(collectionTag("ready-to-ship"), "medusa:collection:ready-to-ship");
  assert.deepEqual(collectionTags("ready-to-ship"), [
    CATALOG_TAG,
    "medusa:collection:ready-to-ship",
  ]);
});

test("collection handles are validated like every other tag input", () => {
  assert.throws(() => collectionTag("Ready To Ship"));
  assert.throws(() => collectionTags(""));
});

test("collectTags includes collections and still dedupes", () => {
  const tags = collectTags({
    collectionHandles: ["ready-to-ship", "ready-to-ship"],
    catalog: true,
  });

  assert.deepEqual(tags, [CATALOG_TAG, "medusa:collection:ready-to-ship"]);
});

test("a collections-only invalidation request is accepted", () => {
  const parsed = revalidateRequestSchema.safeParse({
    collectionHandles: ["ready-to-ship"],
  });

  assert.equal(parsed.success, true);
});

test("collectTags throws on an unsafe collection handle", () => {
  assert.throws(() => collectTags({ collectionHandles: ["Ready To Ship"] }));
});

// --- request schema -------------------------------------------------------

test("accepts a well-formed invalidation request", () => {
  const parsed = revalidateRequestSchema.safeParse({
    catalog: true,
    productHandles: ["arch-bust"],
  });

  assert.equal(parsed.success, true);
});

test("rejects unknown keys, empty actions, and oversized lists", () => {
  assert.equal(revalidateRequestSchema.safeParse({ catalog: true, extra: 1 }).success, false);
  assert.equal(revalidateRequestSchema.safeParse({}).success, false);
  assert.equal(
    revalidateRequestSchema.safeParse({ productHandles: Array(51).fill("vase") }).success,
    false,
  );
  assert.equal(
    revalidateRequestSchema.safeParse({ productHandles: ["Not A Slug"] }).success,
    false,
  );
});

// --- webhook signature ----------------------------------------------------

test("a correct signature verifies", () => {
  const body = JSON.stringify({ catalog: true });
  const header = `sha256=${signBody(body, SECRET)}`;

  assert.equal(verifySignature(body, header, SECRET), true);
  assert.equal(SIGNATURE_HEADER, "x-forma-signature");
});

test("uppercase hex still verifies", () => {
  const body = "{}";
  const header = `sha256=${signBody(body, SECRET).toUpperCase()}`;

  assert.equal(verifySignature(body, header, SECRET), true);
});

test("a tampered body, wrong secret, or malformed header is rejected", () => {
  const body = JSON.stringify({ catalog: true });
  const header = `sha256=${signBody(body, SECRET)}`;

  assert.equal(verifySignature(`${body} `, header, SECRET), false);
  assert.equal(verifySignature(body, header, `${SECRET}-other`), false);
  assert.equal(verifySignature(body, null, SECRET), false);
  assert.equal(verifySignature(body, "", SECRET), false);
  assert.equal(verifySignature(body, `sha256=`, SECRET), false);
  assert.equal(verifySignature(body, `sha1=${signBody(body, SECRET)}`, SECRET), false);
  assert.equal(verifySignature(body, `sha256=zzzz`, SECRET), false);
});

test("an absent or short secret never verifies (fail closed)", () => {
  const body = "{}";

  assert.equal(verifySignature(body, `sha256=${signBody(body, "short")}`, "short"), false);
  assert.equal(verifySignature(body, `sha256=${signBody(body, SECRET)}`, null), false);
  assert.equal(verifySignature(body, `sha256=${signBody(body, SECRET)}`, ""), false);
});

// --- secret policy --------------------------------------------------------

test("the revalidation secret must be long and not a placeholder", () => {
  assert.equal(MIN_REVALIDATE_SECRET_LENGTH, 32);
  assert.equal(revalidateSecretProblem("x".repeat(31)), "short");
  assert.equal(revalidateSecretProblem(SECRET), null);
  assert.equal(revalidateSecretProblem("replace_me_replace_me_replace_me_1234"), "placeholder");
});
