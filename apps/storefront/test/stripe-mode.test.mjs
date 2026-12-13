/**
 * The launch gate's arithmetic, tested where it cannot drift: a test key must not
 * take a real card in production, and a live key must not be mistaken for one.
 */
import test from "node:test"
import assert from "node:assert/strict"

import {
  paymentsClosedToPublic,
  stripeModeOf,
} from "../src/lib/payments/stripe-mode.ts"

test("the key prefix is the mode", () => {
  assert.equal(stripeModeOf("pk_test_51Abc"), "test")
  assert.equal(stripeModeOf("pk_live_51Abc"), "live")
  assert.equal(stripeModeOf(null), "unset")
  assert.equal(stripeModeOf(""), "unset")
  assert.equal(stripeModeOf("sk_live_shouldNeverBeHere"), "unset")
  assert.equal(stripeModeOf("pk_unknown"), "unset")
})

test("production closes cards for everything but a live key", () => {
  assert.equal(paymentsClosedToPublic("live", true), false)
  assert.equal(paymentsClosedToPublic("test", true), true)
  assert.equal(paymentsClosedToPublic("unset", true), true)
})

test("development is never closed, because test keys are how it is exercised", () => {
  assert.equal(paymentsClosedToPublic("test", false), false)
  assert.equal(paymentsClosedToPublic("unset", false), false)
})
