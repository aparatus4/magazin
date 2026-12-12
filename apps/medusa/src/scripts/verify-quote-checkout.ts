import { existsSync } from "node:fs"
import { join } from "node:path"

import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

import { QuotePriceSnapshotSchema, type QuotePriceSnapshot } from "@forma/contracts/quote"
import { fromMedusaAmount, toMedusaAmount } from "@forma/contracts/money"

import { QUOTES_MODULE } from "../modules/quotes"
import { clearQuoteCapabilitiesCache } from "../lib/quotes/capabilities"
import { quoteSnapshotSha256 } from "../lib/quotes/snapshot"
import {
  completeQuoteCheckout,
  prepareQuotePayment,
  QUOTE_STRIPE_PROVIDER_ID,
} from "../lib/quotes/checkout"
import { readPaymentTruth } from "../lib/payments/read-payment-truth"
import { createQuoteWorkflow } from "../workflows/quotes/create-quote"
import { acceptQuoteWorkflow } from "../workflows/quotes/accept-quote"
import quoteOrderLinkSubscriber from "../subscribers/quote-order-link"
import { QUOTE_BODY_PARSER_ROUTES } from "../api/middlewares"
import {
  QUOTE_BODY_LIMITS,
  idempotencyAppliesTo,
  quoteRateBucketFor,
} from "../lib/security/policy"
import { QuoteCheckoutBodySchema, parseBody } from "../api/store/custom/quotes/validators"

/* eslint-disable no-console */

const OWNER_PREFIX = "cus_verify_qpay"

const CAPABILITIES = {
  schema_version: 1,
  capabilities_version: "verify-v1",
  processes: [
    {
      key: "fdm",
      label: "FDM",
      extensions: ["stl", "obj", "3mf"],
      build_envelope_mm: { x_mm: 256, y_mm: 256, z_mm: 256 },
      max_triangles: 750_000,
      materials: [
        {
          key: "pla",
          label: "PLA",
          finishes: [{ key: "matte", label: "Matte" }],
        },
      ],
      infill_percent: { min: 10, max: 100 },
      layer_height_mm: { min: 0.1, max: 0.4 },
      turnaround_business_days: 5,
    },
  ],
}

const PRICE: QuotePriceSnapshot = {
  schema_version: 1,
  pricing_version: "verify-v1",
  currency_code: "ron",
  quantity: 1,
  volume_cm3: 12.5,
  machine_seconds: 3600,
  material_rate_minor_per_cm3: 200,
  machine_rate_minor_per_second: 1,
  // Same arithmetic the engine applies: 6,100 per piece plus one 5,000 setup
  // fee for the order. A snapshot that does not reproduce its own sum is
  // refused by the service.
  unit_minor: 6_100,
  total_minor: 11_100,
  setup_minor: 5_000,
  material_minor: 2_500,
  machine_minor: 3_600,
  postprocess_minor: 0,
  minimum_minor: 5_000,
  margin_bps: 10_000,
  rounding: "ceil_each_component_then_total",
}

const SHIPPING_ADDRESS = {
  first_name: "Verificare",
  last_name: "Checkout",
  address_1: "Str. Probei 1",
  city: "Cluj-Napoca",
  postal_code: "400001",
  country_code: "ro",
}

/** Stripe's documented test PaymentMethod token; no card number is ever used. */
const STRIPE_TEST_PAYMENT_METHOD = "pm_card_visa"

type StripeIntent = {
  id: string
  status: string
  amount: number
  currency: string
  client_secret?: string
  last_payment_error?: { message?: string }
}

async function stripeFetch(path: string, body: URLSearchParams): Promise<StripeIntent> {
  const key = process.env.STRIPE_API_KEY
  if (!key) throw new Error("STRIPE_API_KEY is not set")
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  })
  const json = (await response.json()) as StripeIntent & { error?: { message?: string } }
  if (!response.ok) {
    throw new Error(`stripe ${response.status}: ${json.error?.message ?? "unknown"}`)
  }
  return json
}

/**
 * `pnpm --dir apps/medusa verify:quote-checkout`
 *
 * Item 2576. Static: the two routes and the subscriber exist, the completion
 * route has its own budget and body cap, the checkout stays outside the
 * idempotency replay (it answers a payment credential), and the body schema
 * refuses every browser-owned key. Runtime: an accepted quote becomes a cart
 * with a shipping method, a Payment Collection and a real Stripe PaymentIntent
 * against the sandbox; an unpaid completion is refused without leaking Stripe's
 * text; the intent is confirmed with Stripe's test payment method; the cart is
 * completed through Medusa's own workflow into one order whose total equals the
 * cart's; the Quote↔Order link is written once, the repeat returns the same
 * order, and the subscriber agrees. The order, payment and fixture rows are
 * removed afterwards.
 *
 * Not proven here: a browser 3-D Secure challenge (no card form exists yet) and
 * a deployed Resend sender for the receipt.
 */
export default async function verifyQuoteCheckout({ container }: ExecArgs) {
  const failures: string[] = []
  let passes = 0
  let skipped = 0

  const pass = (name: string) => {
    passes += 1
    console.log(`  ok   ${name}`)
  }
  const fail = (name: string, detail: string) => {
    failures.push(`${name}: ${detail}`)
    console.error(`  FAIL ${name}: ${detail}`)
  }
  const skip = (name: string, why: string) => {
    skipped += 1
    console.log(`  skip ${name} (${why})`)
  }
  const check = async <T>(name: string, fn: () => Promise<T>): Promise<T | undefined> => {
    try {
      const value = await fn()
      pass(name)
      return value
    } catch (error) {
      fail(name, (error as Error).message.split("\n")[0])
      return undefined
    }
  }
  const refuse = async (name: string, fn: () => Promise<unknown>, code: string) => {
    try {
      await fn()
      fail(name, `expected ${code}, but the call succeeded`)
    } catch (error) {
      const message = (error as Error).message ?? ""
      if (message.includes(code)) pass(name)
      else fail(name, `expected ${code}, got "${message.split("\n")[0]}"`)
    }
  }

  /* ---------------------------------------------------------------- *
   * Static
   * ---------------------------------------------------------------- */

  const srcDir = join(process.cwd(), "src")
  const files = [
    "api/store/custom/quotes/[id]/checkout/route.ts",
    "api/store/custom/quotes/[id]/complete/route.ts",
    "subscribers/quote-order-link.ts",
    "lib/quotes/checkout.ts",
  ]
  const missing = files.filter((file) => !existsSync(join(srcDir, file)))
  if (missing.length === 0) pass(`all ${files.length} checkout files exist`)
  else fail("checkout files", missing.join(","))

  const bucketMap: Array<[string, string, string | null]> = [
    ["POST", "/store/custom/quotes/quo_1/checkout", "quotes:checkout"],
    ["POST", "/store/custom/quotes/quo_1/complete", "quotes:complete"],
    ["POST", "/STORE/CUSTOM/QUOTES/QUO_1/COMPLETE/", "quotes:complete"],
    ["GET", "/store/custom/quotes/quo_1/complete", null],
    ["POST", "/store/custom/quotes/quo_1/completeXYZ", null],
  ]
  const bucketMisses = bucketMap.filter(
    ([method, path, expected]) => quoteRateBucketFor(method, path) !== expected,
  )
  if (bucketMisses.length === 0) pass("checkout and completion have their own budgets")
  else fail("rate buckets", JSON.stringify(bucketMisses))

  const completeMatcher = QUOTE_BODY_PARSER_ROUTES.filter((route) =>
    route.matcher.test("/store/custom/quotes/quo_1/complete"),
  )
  if (
    completeMatcher.length === 1 &&
    completeMatcher[0]!.bodyParser.sizeLimit === QUOTE_BODY_LIMITS.complete
  ) {
    pass("the completion route has its own 2 KB body cap")
  } else {
    fail("completion body cap", JSON.stringify(completeMatcher))
  }

  if (
    idempotencyAppliesTo("POST", "/store/custom/quotes/quo_1/checkout") === false &&
    idempotencyAppliesTo("POST", "/store/custom/quotes/quo_1/complete") === true
  ) {
    pass("checkout is outside the replay surface, completion inside")
  } else {
    fail("replay exclusions", "checkout or completion answered the wrong way")
  }

  const schemaCases: Array<[string, unknown, boolean]> = [
    ["an empty body is accepted", {}, true],
    ["email and a Romania address are accepted", { email: "a@example.test", shipping_address: SHIPPING_ADDRESS }, true],
    ["an amount is refused by name", { amount_minor: 1 }, false],
    ["a total is refused by name", { total_minor: 1 }, false],
    ["an owner is refused by name", { owner_customer_id: "cus_x" }, false],
    ["a currency is refused by name", { currency_code: "eur" }, false],
    ["a cart id is refused by name", { cart_id: "cart_x" }, false],
    ["a non-Romanian address is refused", { shipping_address: { ...SHIPPING_ADDRESS, country_code: "de" } }, false],
    ["a partial address is refused", { shipping_address: { first_name: "A" } }, false],
  ]
  const schemaMisses = schemaCases.filter(([, body, shouldPass]) => {
    const result = QuoteCheckoutBodySchema.safeParse(body)
    return result.success !== shouldPass
  })
  if (schemaMisses.length === 0) pass(`the checkout body schema holds ${schemaCases.length} cases`)
  else fail("checkout body schema", schemaMisses.map(([name]) => name).join("; "))

  try {
    parseBody(QuoteCheckoutBodySchema, { unit_minor: 1 })
    fail("parseBody refuses a unit price", "the call succeeded")
  } catch (error) {
    if ((error as Error).message.includes("unit_minor")) pass("parseBody refuses a unit price")
    else fail("parseBody refusal", (error as Error).message)
  }

  /* ---------------------------------------------------------------- *
   * Runtime setup
   * ---------------------------------------------------------------- */

  process.env.QUOTE_CAPABILITIES_JSON = JSON.stringify(CAPABILITIES)
  clearQuoteCapabilitiesCache()

  const knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any
  const service = container.resolve(QUOTES_MODULE) as any

  const purgeQuoteRows = async (quoteIds: string[]) => {
    if (quoteIds.length === 0) return
    await knex("customer_customer_quotes_quote").whereIn("quote_id", quoteIds).del()
    await knex("quotes_quote_cart_cart").whereIn("quote_id", quoteIds).del()
    await knex("quotes_quote_order_order").whereIn("quote_id", quoteIds).del()
    await knex("quote_event").whereIn("quote_id", quoteIds).del()
    await knex("quote_analysis").whereIn("quote_id", quoteIds).del()
    await knex("quote_asset").whereIn("quote_id", quoteIds).del()
    await knex("quote").whereIn("id", quoteIds).del()
  }

  const purgeFixtures = async () => {
    const rows: { id: string }[] = await knex("quote")
      .select("id")
      .whereLike("owner_customer_id", `${OWNER_PREFIX}%`)
    const quoteIds = rows.map((row) => row.id)

    const cartRows: { cart_id: string }[] = quoteIds.length
      ? await knex("quotes_quote_cart_cart").whereIn("quote_id", quoteIds).select("cart_id")
      : []
    const cartIds = cartRows.map((row) => row.cart_id)

    const orderRows: { order_id: string }[] = quoteIds.length
      ? await knex("quotes_quote_order_order").whereIn("quote_id", quoteIds).select("order_id")
      : []
    const orderIds = orderRows.map((row) => row.order_id)

    const collectionIds: string[] = []
    if (cartIds.length > 0) {
      const rows = await knex("cart_payment_collection")
        .whereIn("cart_id", cartIds)
        .select("payment_collection_id")
      collectionIds.push(...rows.map((row: { payment_collection_id: string }) => row.payment_collection_id))
    }
    if (orderIds.length > 0) {
      const rows = await knex("order_payment_collection")
        .whereIn("order_id", orderIds)
        .select("payment_collection_id")
      collectionIds.push(...rows.map((row: { payment_collection_id: string }) => row.payment_collection_id))
    }
    const uniqueCollections = [...new Set(collectionIds)]

    if (uniqueCollections.length > 0) {
      await knex("capture").whereIn("payment_collection_id", uniqueCollections).del().catch(() => undefined)
      await knex("refund").whereIn("payment_collection_id", uniqueCollections).del().catch(() => undefined)
      await knex("payment").whereIn("payment_collection_id", uniqueCollections).del()
      await knex("payment_session").whereIn("payment_collection_id", uniqueCollections).del()
      await knex("payment_collection_payment_providers").whereIn("payment_collection_id", uniqueCollections).del()
    }
    if (cartIds.length > 0) {
      await knex("cart_payment_collection").whereIn("cart_id", cartIds).del()
    }
    if (orderIds.length > 0) {
      await knex("order_payment_collection").whereIn("order_id", orderIds).del()
    }
    if (uniqueCollections.length > 0) {
      await knex("payment_collection").whereIn("id", uniqueCollections).del()
    }
    if (cartIds.length > 0) {
      const cartService = container.resolve(Modules.CART) as any
      await cartService.deleteCarts(cartIds).catch(() => undefined)
    }
    if (orderIds.length > 0) {
      const orderService = container.resolve(Modules.ORDER) as any
      await orderService.deleteOrders(orderIds).catch(() => undefined)
    }
    await purgeQuoteRows(quoteIds)

    const customerService = container.resolve(Modules.CUSTOMER) as any
    const customers: { id: string }[] = await knex("customer")
      .select("id")
      .whereLike("id", `${OWNER_PREFIX}%`)
    if (customers.length > 0) {
      await customerService.deleteCustomers(customers.map((row) => row.id)).catch(() => undefined)
    }
  }

  let schemaReady = true
  try {
    await service.listQuotesForOwner(`${OWNER_PREFIX}_probe`)
  } catch (error) {
    schemaReady = false
    console.log(
      "runtime: SKIPPED — the quote tables are not migrated " +
        `(${(error as Error).message.split("\n")[0]})`,
    )
  }

  if (!schemaReady) {
    console.log(`static only: ${passes} passed, ${failures.length} failed`)
    if (failures.length > 0) throw new Error(`verify:quote-checkout found ${failures.length} problem(s)`)
    console.log("verify:quote-checkout OK (static)")
    return
  }

  await purgeFixtures()

  const owner = `${OWNER_PREFIX}_${Date.now()}`
  const customerService = container.resolve(Modules.CUSTOMER) as any
  await customerService.createCustomers([{ id: owner, email: `${owner}@example.test` }])
  const customer = { kind: "customer" as const, id: owner, roles: [] as any[] }
  const stranger = { kind: "customer" as const, id: `${owner}_stranger`, roles: [] as any[] }

  const run = async (workflow: any, input: unknown): Promise<any> => {
    const outcome = await workflow(container).run({ input, throwOnError: false })
    if (outcome.errors?.length) throw outcome.errors[0].error
    if (!outcome.result) throw new Error("workflow returned no result")
    return outcome.result
  }

  let quoteId = ""
  let cartId = ""
  let sessionId = ""
  /** The cart's shipping total in bani, read back from Medusa. */
  let checkoutShippingMinor = 0

  await check("an accepted quote becomes a payable cart", async () => {
    const created = await run(createQuoteWorkflow as any, {
      process_key: "fdm",
      material_key: "pla",
      finish_key: "matte",
      quantity: 1,
      layer_height_mm: 0.2,
      owner_customer_id: owner,
      actor: customer,
      idempotency_key: `qpay-${Date.now()}`,
    })
    quoteId = created.quote.id

    await knex("quote")
      .where({ id: quoteId })
      .update({
        status: "sent",
        aggregate_version: 2,
        spec_revision: 1,
        total_minor: PRICE.total_minor,
        pricing_version: PRICE.pricing_version,
        pricing_snapshot: JSON.stringify(PRICE),
        snapshot_sha256: quoteSnapshotSha256(PRICE),
        expires_at: new Date(Date.now() + 60 * 60 * 1000),
      })
    const fresh = await service.retrieveQuoteOrThrow(quoteId)
    await run(acceptQuoteWorkflow as any, {
      quote_id: quoteId,
      actor: customer,
      request: {
        expected_aggregate_version: fresh.aggregate_version,
        accepted_spec_revision: fresh.spec_revision,
        snapshot_sha256: fresh.snapshot_sha256,
      },
    })

    const checkout = await prepareQuotePayment(container, {
      quote_id: quoteId,
      actor: customer,
      request: { email: `${owner}@example.test`, shipping_address: SHIPPING_ADDRESS },
    })
    cartId = checkout.cart_id
    sessionId = checkout.payment_session_id

    if (checkout.currency_code !== "ron") throw new Error(`currency ${checkout.currency_code}`)
    // `checkout.amount` is Medusa's major-unit cart total (136.00 for a 111.00
    // quote plus 25.00 shipping); the absolute assertions are made in bani
    // below, after the cart is read back.
    if (!Number.isFinite(checkout.amount) || checkout.amount <= 0) {
      throw new Error(`amount ${checkout.amount} is not a positive total`)
    }
    if (!checkout.client_secret?.startsWith("pi_") || !checkout.client_secret.includes("_secret_")) {
      throw new Error("no Stripe PaymentIntent client secret")
    }
    if (!checkout.created) throw new Error("the first checkout was not marked created")

    const { data } = await (container.resolve(ContainerRegistrationKeys.QUERY) as any).graph({
      entity: "cart",
      fields: [
        "id",
        "email",
        "shipping_address.city",
        "shipping_methods.id",
        "total",
        "item_total",
        "shipping_total",
        "items.unit_price",
        "items.quantity",
        "items.metadata",
      ],
      filters: { id: cartId },
    })
    const cart = data[0]
    if (!cart?.shipping_methods?.length) throw new Error("no shipping method on the cart")
    if (cart.email !== `${owner}@example.test`) throw new Error("email not applied")
    if (cart.shipping_address?.city !== "Cluj-Napoca") throw new Error("address not applied")
    if (Number(cart.total) !== checkout.amount) throw new Error("amount is not the cart total")

    // Absolute money, in bani. Every assertion here used to be relative
    // (`amount <= unit_minor`, `total === cart.total`), which is exactly why a
    // 100× unit error and a missing per-order setup fee both passed.
    const items = (cart.items ?? []) as {
      unit_price?: number | string | null
      quantity?: number | null
      metadata?: Record<string, unknown> | null
    }[]
    const priced = items.find((item) => item.metadata?.quote_id === quoteId)
    if (!priced) throw new Error("no cart line claims the quote")
    if (Number(priced.unit_price) !== toMedusaAmount(PRICE.unit_minor)) {
      throw new Error(
        `unit price ${priced.unit_price}, expected ${toMedusaAmount(PRICE.unit_minor)}`,
      )
    }
    if (Number(priced.quantity) !== PRICE.quantity) {
      throw new Error(`quantity ${priced.quantity}, expected ${PRICE.quantity}`)
    }
    if (fromMedusaAmount(cart.item_total) !== PRICE.total_minor) {
      throw new Error(
        `item total ${fromMedusaAmount(cart.item_total)} bani, expected ${PRICE.total_minor}`,
      )
    }
    checkoutShippingMinor = fromMedusaAmount(cart.shipping_total)
    if (checkoutShippingMinor <= 0) throw new Error("no shipping total on the cart")

    const collection = await knex("payment_session").where({ id: sessionId }).first()
    if (!collection) throw new Error("no payment session row")
    if (collection.provider_id !== QUOTE_STRIPE_PROVIDER_ID) {
      throw new Error(`provider ${collection.provider_id}`)
    }
  })

  await check("a repeat checkout reuses the same session", async () => {
    const again = await prepareQuotePayment(container, {
      quote_id: quoteId,
      actor: customer,
      request: {},
    })
    if (again.created) throw new Error("a second session was created")
    if (again.payment_session_id !== sessionId) throw new Error("a different session")
    if (again.cart_id !== cartId) throw new Error("a different cart")
    const { count } = await knex("payment_session")
      .where({ payment_collection_id: again.payment_collection_id })
      .count({ count: "*" })
      .first()
    if (Number(count) !== 1) throw new Error(`${count} sessions on the collection`)
  })

  await refuse(
    "a foreign actor cannot prepare the checkout",
    () => prepareQuotePayment(container, { quote_id: quoteId, actor: stranger, request: {} }),
    "QUOTE_NOT_FOUND",
  )

  await refuse(
    "an unpaid cart is refused by completion, without Stripe's text",
    () => completeQuoteCheckout(container, { quote_id: quoteId, actor: customer }),
    "PAYMENT_INCOMPLETE",
  )

  await check("a refused completion placed no order", async () => {
    const { count } = await knex("quotes_quote_order_order").where({ quote_id: quoteId }).count({ count: "*" }).first()
    if (Number(count) !== 0) throw new Error(`${count} order link(s) exist`)
  })

  let orderId = ""
  let orderTotal = 0

  const stripeKey = process.env.STRIPE_API_KEY
  if (!stripeKey || !stripeKey.startsWith("sk_test_")) {
    skip("the Stripe test payment and the order", "STRIPE_API_KEY is not a test secret key")
  } else {
    await check("Stripe confirms the sandbox PaymentIntent", async () => {
      const session = await knex("payment_session").where({ id: sessionId }).first()
      const data = typeof session.data === "string" ? JSON.parse(session.data) : session.data
      const intentId: string = data?.id
      if (!intentId?.startsWith("pi_")) throw new Error(`session data carries no intent id (${intentId})`)

      const confirmed = await stripeFetch(
        `payment_intents/${intentId}/confirm`,
        new URLSearchParams({
          payment_method: STRIPE_TEST_PAYMENT_METHOD,
          return_url: "https://example.test/quote/return",
        }),
      )
      if (!["succeeded", "requires_capture"].includes(confirmed.status)) {
        throw new Error(
          `intent status ${confirmed.status}: ${confirmed.last_payment_error?.message ?? ""}`,
        )
      }
      // Stripe counts in bani again. This is the number a customer's bank sees,
      // so it is the one absolute assertion the old verifier lacked: an 86.00
      // RON cart used to reach Stripe as 860000 because the bani snapshot was
      // written into a major-unit amount.
      const expectedStripeAmount = PRICE.total_minor + checkoutShippingMinor
      if (confirmed.amount !== expectedStripeAmount) {
        throw new Error(`intent amount ${confirmed.amount}, expected ${expectedStripeAmount}`)
      }
      if (confirmed.currency !== "ron") throw new Error(`intent currency ${confirmed.currency}`)
    })

    await check("completion places exactly one Medusa order", async () => {
      const first = await completeQuoteCheckout(container, { quote_id: quoteId, actor: customer })
      if (!first.created) throw new Error("the first completion was not marked created")
      orderId = first.order.id
      orderTotal = first.order.total
      if (first.order.currency_code !== "ron") throw new Error(`order currency ${first.order.currency_code}`)
      const expectedOrderMinor = PRICE.total_minor + checkoutShippingMinor
      if (fromMedusaAmount(orderTotal) !== expectedOrderMinor) {
        throw new Error(
          `order total ${fromMedusaAmount(orderTotal)} bani, expected ${expectedOrderMinor}`,
        )
      }

      const links = await knex("quotes_quote_order_order").where({ quote_id: quoteId }).select("order_id")
      if (links.length !== 1) throw new Error(`${links.length} order links`)
      if (links[0].order_id !== orderId) throw new Error("link names another order")

      const { data } = await (container.resolve(ContainerRegistrationKeys.QUERY) as any).graph({
        entity: "cart",
        fields: ["id", "total", "completed_at"],
        filters: { id: cartId },
      })
      if (!data[0]?.completed_at) throw new Error("the cart is not completed")
      if (Number(data[0].total) !== orderTotal) {
        throw new Error(`order total ${orderTotal} !== cart total ${data[0].total}`)
      }
    })

    await check("a completion replay returns the same order", async () => {
      const again = await completeQuoteCheckout(container, { quote_id: quoteId, actor: customer })
      if (again.created) throw new Error("a second order was reported as created")
      if (again.order.id !== orderId) throw new Error("a different order came back")
      const { count } = await knex("order")
        .join("order_cart", "order.id", "order_cart.order_id")
        .where("order_cart.cart_id", cartId)
        .count({ count: "*" })
        .first()
      if (Number(count) !== 1) throw new Error(`${count} orders for the cart`)
    })

    await check("the order.placed subscriber agrees with the link", async () => {
      await quoteOrderLinkSubscriber({
        event: { data: { id: orderId } },
        container,
        pluginOptions: {},
      } as any)
      const links = await knex("quotes_quote_order_order")
        .where({ quote_id: quoteId })
        .whereNull("deleted_at")
        .select("order_id")
      if (links.length !== 1 || links[0].order_id !== orderId) {
        throw new Error(`${links.length} live link(s) after the subscriber`)
      }
    })

    await check("Medusa records the payment as captured for the full total", async () => {
      const { data } = await (container.resolve(ContainerRegistrationKeys.QUERY) as any).graph({
        entity: "order",
        fields: ["id", "payment_collections.id"],
        filters: { id: orderId },
      })
      const collectionId = data[0]?.payment_collections?.[0]?.id
      if (!collectionId) throw new Error("the order has no payment collection")
      const truth = await readPaymentTruth(container, collectionId)
      if (!truth) throw new Error("no payment truth")
      if (Math.abs(truth.totals.captured_amount - orderTotal) > 0.01) {
        throw new Error(`captured ${truth.totals.captured_amount} !== ${orderTotal}`)
      }
      if (truth.totals.refund_count !== 0) throw new Error("a refund was recorded")
    })
  }

  await check("fixtures removed", async () => {
    await purgeFixtures()
    const remaining = await knex("quote").select("id").whereLike("owner_customer_id", `${OWNER_PREFIX}%`)
    if (remaining.length > 0) throw new Error(`${remaining.length} fixture quote(s) left`)
    if (orderId) {
      const order = await knex("order").where({ id: orderId }).first()
      if (order) throw new Error("the fixture order survived")
    }
  })

  console.log(`\n${passes} passed, ${failures.length} failed, ${skipped} skipped`)
  if (failures.length > 0) {
    for (const failure of failures) console.error(`FAIL ${failure}`)
    throw new Error(`verify:quote-checkout found ${failures.length} problem(s)`)
  }
  console.log("verify:quote-checkout OK")
}
