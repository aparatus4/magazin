import assert from "node:assert/strict"
import { test } from "node:test"

import { ObjectKeyError, assertImageKeyExtension, assertObjectKey, parseObjectKey } from "../src/keys.ts"

const OWNER = "commission_01M8QXKC1KQDG8P61DEV39A8XX"
const ASSET = "0192f0a1-7c3b-7d2e-8f10-0a1b2c3d4e5f"
const NONCE = "abcdefghijklmnopqrstuv" // 22 base64url characters

const key = (overrides = {}) => {
  const parts = {
    module: "commissions",
    owner: OWNER,
    asset: ASSET,
    nonce: NONCE,
    ext: "jpg",
    ...overrides,
  }
  return `v1/${parts.module}/${parts.owner}/${parts.asset}/${parts.nonce}.${parts.ext}`
}

test("a valid key parses into its parts", () => {
  const parsed = parseObjectKey(key())
  assert.deepEqual(parsed, {
    module: "commissions",
    ownerId: OWNER,
    publicAssetId: ASSET,
    nonce: NONCE,
    extension: "jpg",
  })
})

test("Medusa's uppercase IDs are accepted (regression: the plan's [a-z0-9_] class)", () => {
  assert.equal(parseObjectKey(key()).ownerId, OWNER)
  assert.equal(assertObjectKey(key(), { module: "commissions", ownerId: OWNER }).extension, "jpg")
})

test("quotes keys parse and are rejected by a commissions owner assertion", () => {
  const quoteKey = key({ module: "quotes", owner: "quote_01ABC" })
  assert.equal(parseObjectKey(quoteKey).module, "quotes")
  assert.throws(
    () => assertObjectKey(quoteKey, { module: "commissions", ownerId: "quote_01ABC" }),
    ObjectKeyError,
  )
})

test("a different owner in the same module is a prefix mismatch", () => {
  assert.throws(
    () => assertObjectKey(key({ owner: "commission_OTHER" }), { module: "commissions", ownerId: OWNER }),
    (error) => error instanceof ObjectKeyError && error.message === "KEY_PREFIX_MISMATCH",
  )
})

test("keys with traversal, wrong nonce length, or a bad asset id are refused", () => {
  const bad = [
    key().replace("v1/", "v1/../"),
    key({ nonce: "short" }),
    key({ nonce: "abcdefghijklmnopqrstuvw" }),
    key({ asset: "not-a-uuid" }),
    key({ asset: "0192F0A1-7C3B-7D2E-8F10-0A1B2C3D4E5F" }),
    `v1/commissions/${OWNER}/${ASSET}/${NONCE}.gif`,
    `v1/commissions/${OWNER}/${ASSET}/${NONCE}`,
    `v1/commissions//${ASSET}/${NONCE}.jpg`,
    `v2/commissions/${OWNER}/${ASSET}/${NONCE}.jpg`,
    "x".repeat(600),
  ]
  for (const candidate of bad) {
    assert.throws(() => parseObjectKey(candidate), ObjectKeyError, candidate.slice(0, 60))
  }
})

test("assertImageKeyExtension distinguishes image and model keys", () => {
  assert.equal(assertImageKeyExtension(key({ ext: "webp" })), "webp")
  assert.equal(assertImageKeyExtension(key({ ext: "png" })), "png")
  assert.throws(
    () => assertImageKeyExtension(key({ ext: "stl" })),
    (error) => error instanceof ObjectKeyError && error.message === "KEY_NOT_AN_IMAGE",
  )
})
