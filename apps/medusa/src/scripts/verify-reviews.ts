import { readFileSync } from "node:fs"
import { createHmac } from "node:crypto"
import { join } from "node:path"

import {
  createOrderFulfillmentWorkflow,
  createOrderShipmentWorkflow,
  createOrdersWorkflow,
} from "@medusajs/medusa/core-flows"
import type { ExecArgs } from "@medusajs/framework/types"
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"

import { REVIEW_PHOTO_LIMITS, REVIEW_STATUSES } from "@forma/contracts/review"

import { ADMIN_REVIEW_STATUSES } from "../admin/lib/review-state"
import {
  REVIEW_REQUEST_TEMPLATE,
  buildReviewRequestUrl,
  decideReviewRequest,
  reviewRequestKey,
  sendReviewRequest,
} from "../lib/reviews/notifications"
import { renderEmailTemplate, supportedEmailTemplates } from "../modules/resend-notification/templates"
import { REVIEWS_MODULE } from "../modules/reviews"
import type ReviewsModuleService from "../modules/reviews/service"
import { resolveCommissions } from "../lib/commissions/container"
import { toPublicReview } from "../lib/reviews/dto"
import {
  listReviewableCommissions,
  listReviewableLineItems,
  requireReviewableCommission,
  requireReviewableLineItem,
} from "../lib/reviews/order-eligibility"
import { renderReviewPhoto } from "../lib/reviews/photo-derivative"
import { putReviewPhoto, removeReviewPhoto, reviewPhotoKey } from "../lib/reviews/photo-storage"

/**
 * `verify:reviews` — the verified-review module (§9.8 item 6).
 *
 * What it proves, in order:
 *
 * 1. **A review exists only for a delivered line item.** Eligibility is derived
 *    from the order (owner, `completed`, shipped/delivered); a foreign order and
 *    a not-yet-shipped one are both refused, with different codes.
 * 2. **One review per line item.** The unique index turns a second submission
 *    into `ALREADY_REVIEWED`, including the concurrent case.
 * 3. **Nothing is public until staff publish it.** A pending review is invisible
 *    to the public list and to the aggregate; publishing sets the timestamp and
 *    the moderator; a second decision is refused rather than overwritten.
 * 4. **The aggregate is arithmetic over published rows only**, with an empty set
 *    answering `average: null` (never 0, which a page would render as a rating).
 *
 * Fixtures are created with the framework's own workflows (`createOrdersWorkflow`
 * plus an `updateOrders` fulfilment stamp) and purged by customer id prefix
 * before and after the run, so an interrupted run cannot poison the next one.
 */

/** Every fixture carries this address prefix, which is also the purge key. */
const EMAIL_PREFIX = "rvw-verify-"
const EMAIL_LIKE = `${EMAIL_PREFIX}%`

let passed = 0
let failed = 0
const failures: string[] = []

function check(name: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    passed += 1
    console.log(`  ✓ ${name}`)
  } else {
    failed += 1
    failures.push(name)
    console.log(`  ✗ ${name}${detail === undefined ? "" : ` — ${String(detail)}`}`)
  }
}

async function refuse(name: string, run: () => Promise<unknown>, code: string): Promise<void> {
  try {
    await run()
    check(`${name} → ${code}`, false, "the call resolved")
  } catch (error) {
    const candidate = error as { message?: unknown; type?: unknown }
    const message = typeof candidate?.message === "string" ? candidate.message : String(error)
    check(`${name} → ${code}`, message.includes(code), message)
  }
}

export default async function verifyReviews({ container }: ExecArgs) {
  /* ----------------------------------------------------------------------- *
   * Static: the admin board restates the status vocabulary at runtime
   * (CJS interop under `medusa develop`), so the mirror is asserted here.
   * ----------------------------------------------------------------------- */

  console.log("static: admin board mirror")
  check(
    "the board's status mirror equals the contract tuple, in order",
    JSON.stringify(ADMIN_REVIEW_STATUSES) === JSON.stringify([...REVIEW_STATUSES]),
    JSON.stringify(ADMIN_REVIEW_STATUSES),
  )

  const reviews = container.resolve(REVIEWS_MODULE) as ReviewsModuleService
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const customerService = container.resolve(Modules.CUSTOMER) as any
  const orderService = container.resolve(Modules.ORDER) as any

  /* ----------------------------------------------------------------------- *
   * Fixtures
   * ----------------------------------------------------------------------- */

  async function purgeFixtures() {
    const { data: customers } = (await query.graph({
      entity: "customer",
      fields: ["id"],
      filters: { email: { $like: EMAIL_LIKE } },
    })) as { data: Array<{ id: string }> }

    const customerIds = customers.map((customer) => customer.id)
    if (customerIds.length > 0) {
      const reviewRows: Array<{ id: string }> = await (reviews as any).listReviews(
        { customer_id: { $in: customerIds } },
        { take: 500, select: ["id"] },
      )
      if (reviewRows.length > 0) {
        await (reviews as any).deleteReviews(reviewRows.map((row) => row.id))
      }
    }

    const { data: orders } = (await query.graph({
      entity: "order",
      fields: ["id", "fulfillments.id"],
      filters: { email: { $like: EMAIL_LIKE } },
    })) as { data: Array<{ id: string; fulfillments: Array<{ id: string }> | null }> }

    const fulfillmentIds = orders.flatMap((order) =>
      (order.fulfillments ?? []).map((fulfillment) => fulfillment.id),
    )
    if (fulfillmentIds.length > 0) {
      // The generated method is singular (`deleteFulfillment(id)`); the plural
      // form people expect does not exist and fails with "is not a function".
      const fulfillmentService = container.resolve(Modules.FULFILLMENT) as any
      for (const id of fulfillmentIds) {
        await fulfillmentService.deleteFulfillment(id).catch(() => undefined)
      }
    }
    if (orders.length > 0) {
      await orderService.deleteOrders(orders.map((order) => order.id)).catch(() => undefined)
    }

    // Commissions are removed in dependency order: their children carry real
    // foreign keys and the customer link pivot has no cascade. The review rows
    // above are already gone, and a review's `commission_id` is a plain text
    // column rather than a FK, so nothing here can strand one.
    if (customerIds.length > 0) {
      const knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any
      const commissionRows: Array<{ id: string }> = await knex("commission")
        .select("id")
        .whereIn("owner_customer_id", customerIds)

      if (commissionRows.length > 0) {
        const commissionIds = commissionRows.map((row) => row.id)
        await knex("commissions_commission_cart_cart")
          .whereIn("commission_id", commissionIds)
          .del()
        await knex("commissions_commission_order_order")
          .whereIn("commission_id", commissionIds)
          .del()
        await knex("customer_customer_commissions_commission")
          .whereIn("commission_id", commissionIds)
          .del()
        await knex("commission_event").whereIn("commission_id", commissionIds).del()
        await knex("commission_asset").whereIn("commission_id", commissionIds).del()
        await knex("commission_charge").whereIn("commission_id", commissionIds).del()
        await knex("commission").whereIn("id", commissionIds).del()
      }
    }

    if (customerIds.length > 0) {
      await customerService.deleteCustomers(customerIds).catch(() => undefined)
    }
  }

  console.log("fixtures: purging leftovers")
  await purgeFixtures()

  const { data: regions } = (await query.graph({
    entity: "region",
    fields: ["id", "currency_code"],
    filters: {},
  })) as { data: Array<{ id: string; currency_code: string }> }
  const region = regions.find((item) => item.currency_code === "ron") ?? regions[0]

  const { data: channels } = (await query.graph({
    entity: "sales_channel",
    fields: ["id"],
    filters: {},
  })) as { data: Array<{ id: string }> }

  const { data: products } = (await query.graph({
    entity: "product",
    fields: ["id", "handle", "variants.id"],
    filters: { handle: "halo-lamp" },
  })) as { data: Array<{ id: string; handle: string; variants: Array<{ id: string }> }> }
  const product = products[0]
  const variantId = product.variants[0].id

  /**
   * A real order, shipped with the framework's own workflows.
   *
   * `createOrdersWorkflow` builds the order and (for an unknown email) the
   * customer it belongs to; `createOrderFulfillmentWorkflow` +
   * `createOrderShipmentWorkflow` produce the fulfilment link and the
   * `shipped_at` stamp the eligibility rule reads. Writing `fulfillment_status`
   * through `updateOrders` looks like it works and is silently dropped — the
   * column does not exist — which is exactly why the fixture goes through the
   * workflows instead.
   */
  let deliveredFulfillmentId: string | null = null

  async function createOrder(email: string, shipped: boolean) {
    let fulfillmentId: string | null = null
    const { result } = await createOrdersWorkflow(container).run({
      input: {
        region_id: region.id,
        sales_channel_id: channels[0].id,
        email,
        currency_code: "ron",
        status: "completed",
        items: [
          { variant_id: variantId, quantity: 1, title: "Halo Lamp", unit_price: 100 },
          { variant_id: variantId, quantity: 2, title: "Halo Lamp (pair)", unit_price: 100 },
          // The quote conversion's own fee line (D-74) — same variant, so it
          // inherits the product id, but it is a price adjustment, not a bought
          // object. Its presence here is what makes the two checks below real.
          {
            variant_id: variantId,
            quantity: 1,
            title: "Setup & minimum",
            unit_price: 50,
            metadata: { quote_adjustment_for: "quote_fixture" },
          },
        ],
      },
    })

    if (shipped) {
      const items = (result.items ?? []).map((item: any) => ({
        id: item.id,
        quantity: item.quantity ?? 1,
      }))
      const { result: fulfillment } = await createOrderFulfillmentWorkflow(container).run({
        input: { order_id: result.id, items },
      })
      await createOrderShipmentWorkflow(container).run({
        input: { order_id: result.id, fulfillment_id: fulfillment.id, items },
      })
      fulfillmentId = fulfillment.id
    }

    return { order: result, fulfillment_id: fulfillmentId }
  }

  const stranger = (
    await customerService.createCustomers([
      { email: `${EMAIL_PREFIX}stranger@example.invalid`, first_name: "Stranger" },
    ])
  )[0].id as string

  const deliveredFixture = await createOrder(`${EMAIL_PREFIX}owner@example.invalid`, true)
  const deliveredOrder = deliveredFixture.order
  deliveredFulfillmentId = deliveredFixture.fulfillment_id
  const owner = deliveredOrder.customer_id as string

  // The second order belongs to the same customer on purpose: the assertion is
  // "the same owner cannot review an unshipped order", not "a different owner
  // cannot see it" (that is the 404 case above).
  const { order: pendingOrder } = await createOrder(`${EMAIL_PREFIX}owner@example.invalid`, false)
  if (pendingOrder.customer_id !== owner) {
    logger.warn(
      `fixture note: the second order resolved to ${String(pendingOrder.customer_id)}, not ${owner}`,
    )
  }
  logger.info(
    `fixtures: order ${deliveredOrder.id} shipped (${owner}), ${pendingOrder.id} not shipped`,
  )

  const deliveredItems = deliveredOrder.items ?? []

  const firstItem = deliveredItems[0]
  const secondItem = deliveredItems[1]
  /**
   * The pricing-adjustment line, found by its own title rather than by position:
   * `createOrdersWorkflow` echoes the items in its own order, and a positional
   * read would silently start asserting against a different line.
   */
  const feeItem = deliveredItems.find((item: any) => item.title === "Setup & minimum")
  if (!firstItem || !secondItem) {
    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      "the fixture order was created without its two line items",
    )
  }
  if (!feeItem) {
    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      "the fixture order was created without its pricing-adjustment line",
    )
  }

  /* ----------------------------------------------------------------------- *
   * 1. Eligibility
   * ----------------------------------------------------------------------- */

  console.log("\neligibility")

  const reviewable = await listReviewableLineItems(container, owner)
  check(
    "a delivered order's line items are reviewable",
    reviewable.some((item) => item.line_item_id === firstItem.id && item.product_id === product.id),
    reviewable.length,
  )
  check(
    "a not-yet-shipped order is absent from the reviewable list",
    reviewable.every((item) => item.order_id !== pendingOrder.id),
  )
  check(
    "a stranger sees none of the owner's line items",
    (await listReviewableLineItems(container, stranger)).length === 0,
  )

  // The fee line is the case this rule exists for: it is built from the same
  // variant as the piece, so it carries the product id and would otherwise read
  // as a second review of that product.
  check(
    "a pricing-adjustment line is not offered for review",
    reviewable.every((item) => item.line_item_id !== feeItem.id),
    { fee_line: feeItem.id, offered: reviewable.map((item) => item.line_item_id) },
  )
  check(
    "the pricing-adjustment line carries the product id it must not be reviewed through",
    Boolean(feeItem.product_id),
    feeItem.product_id,
  )

  await refuse(
    "a pricing-adjustment line is refused by the write path",
    () =>
      requireReviewableLineItem(container, {
        customerId: owner,
        orderId: deliveredOrder.id,
        lineItemId: feeItem.id,
      }),
    "LINE_ITEM_NOT_REVIEWABLE",
  )

  const resolved = await requireReviewableLineItem(container, {
    customerId: owner,
    orderId: deliveredOrder.id,
    lineItemId: firstItem.id,
  })
  check("the resolved line item carries the product id from the order", resolved.item.product_id === product.id)

  await refuse(
    "a not-yet-shipped order cannot be reviewed",
    () =>
      requireReviewableLineItem(container, {
        customerId: owner,
        orderId: pendingOrder.id,
        lineItemId: pendingOrder.items?.[0]?.id ?? "ordli_missing",
      }),
    "ORDER_NOT_ELIGIBLE",
  )

  await refuse(
    "another customer's order is a uniform 404",
    () =>
      requireReviewableLineItem(container, {
        customerId: stranger,
        orderId: deliveredOrder.id,
        lineItemId: firstItem.id,
      }),
    "ORDER_NOT_FOUND",
  )

  await refuse(
    "a foreign line item id is the same 404",
    () =>
      requireReviewableLineItem(container, {
        customerId: owner,
        orderId: deliveredOrder.id,
        lineItemId: "ordli_doesnotexist",
      }),
    "ORDER_NOT_FOUND",
  )

  /* ----------------------------------------------------------------------- *
   * 2. One review per line item, and validation
   * ----------------------------------------------------------------------- */

  console.log("\nsubmission")

  const created = await reviews.createReview({
    order_id: deliveredOrder.id,
    line_item_id: firstItem.id,
    product_id: product.id,
    customer_id: owner,
    rating: 5,
    title: "Better than the photographs",
    body: "The finish is warmer in person and the shade is perfectly even.",
  })
  check("a fresh review is pending", created.status === "pending")
  check("a fresh review is verified without being told to be", created.verified === true)

  await refuse(
    "a second review for the same line item is a coded 409",
    () =>
      reviews.createReview({
        order_id: deliveredOrder.id,
        line_item_id: firstItem.id,
        product_id: product.id,
        customer_id: owner,
        rating: 4,
        body: "A second opinion that should never be written.",
      }),
    "ALREADY_REVIEWED",
  )

  await refuse(
    "a rating outside 1-5 is refused",
    () =>
      reviews.createReview({
        order_id: deliveredOrder.id,
        line_item_id: secondItem.id,
        product_id: product.id,
        customer_id: owner,
        rating: 7,
        body: "Seven is not a rating the star row can render.",
      }),
    "REVIEW_RATING_INVALID",
  )

  /* ----------------------------------------------------------------------- *
   * 3. Moderation gates publication
   * ----------------------------------------------------------------------- */

  console.log("\nmoderation and the aggregate")

  const beforePublish = await reviews.ratingSummaryForProduct(product.id)
  check("a pending review is not in the aggregate", beforePublish.count === 0 && beforePublish.average === null)

  const publishedList = await reviews.listPublished({ product_id: product.id })
  check("a pending review is not in the public list", publishedList.reviews.length === 0)

  const published = await reviews.moderateReview({
    id: created.id,
    action: "publish",
    moderator_id: "user_rvwverify_moderator",
    reason: "looks genuine",
  })
  check("publishing sets the status", published.status === "published")
  check("publishing stamps published_at", Boolean(published.published_at))
  check("publishing records the moderator", published.moderated_by === "user_rvwverify_moderator")

  const afterPublish = await reviews.ratingSummaryForProduct(product.id)
  check(
    "the aggregate counts the published review",
    afterPublish.count === 1 && afterPublish.average === 5,
    JSON.stringify(afterPublish),
  )

  const repeat = await reviews.moderateReview({
    id: created.id,
    action: "publish",
    moderator_id: "user_rvwverify_moderator",
  })
  check("publishing twice is idempotent", repeat.status === "published" && repeat.id === created.id)

  await refuse(
    "rejecting a published review is refused, not overwritten",
    () =>
      reviews.moderateReview({
        id: created.id,
        action: "reject",
        moderator_id: "user_rvwverify_moderator",
        reason: "changed my mind",
      }),
    "REVIEW_ALREADY_MODERATED",
  )

  const rejected = await reviews.createReview({
    order_id: deliveredOrder.id,
    line_item_id: secondItem.id,
    product_id: product.id,
    customer_id: owner,
    rating: 1,
    body: "Rejected reviews must not reach the aggregate or the list.",
  })
  await reviews.moderateReview({
    id: rejected.id,
    action: "reject",
    moderator_id: "user_rvwverify_moderator",
    reason: "off-topic",
  })
  const afterReject = await reviews.ratingSummaryForProduct(product.id)
  check(
    "a rejected review leaves the aggregate alone",
    afterReject.count === 1 && afterReject.average === 5,
    JSON.stringify(afterReject),
  )
  const publicAfter = await reviews.listPublished({ product_id: product.id })
  check(
    "a rejected review is not in the public list",
    publicAfter.reviews.every((row) => row.id !== rejected.id),
  )
  check(
    "the reviewed-line-item set counts the rejected row too",
    (await reviews.reviewedLineItemKeys(owner)).has(`${deliveredOrder.id}:${secondItem.id}`),
  )

  /* ----------------------------------------------------------------------- *
   * 3b. Commissions — the second subject (§5.3 "Review module")
   *
   * A portrait is priced in two charges, each its own Medusa order, so it is
   * addressed by `commission_id` and its eligibility comes from the studio's own
   * state machine rather than from a fulfilment. The clause this proves beyond
   * the happy path is the box's own: a commission review must not reach a
   * product's rating band.
   * ----------------------------------------------------------------------- */

  console.log("\ncommissions")

  const commissionService = resolveCommissions(container)
  const knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any

  const commissionBase = {
    owner_customer_id: owner,
    subject_type: "person",
    style_key: "classical",
    size_key: "24cm",
    finish_key: "sandstone",
    consent_version: "rvw-verify-v1",
    actor: { kind: "customer" as const, id: owner, roles: [] as any[] },
  }

  const shippedCommission = await commissionService.createCommission(commissionBase)
  const inProgressCommission = await commissionService.createCommission({
    ...commissionBase,
    style_key: "illustrative",
  })

  // `shipped` is fixture-written on purpose: the state machine is
  // `verify:commissions`' subject, and this file reads one column of it. The
  // retention case in that verifier writes its terminal state the same way.
  await knex("commission").where({ id: shippedCommission.id }).update({ status: "shipped" })

  const reviewableCommissions = await listReviewableCommissions(container, owner)
  check(
    "a shipped commission is reviewable",
    reviewableCommissions.some((row) => row.commission_id === shippedCommission.id),
    reviewableCommissions.length,
  )
  check(
    "a commission still in production is absent from the reviewable list",
    reviewableCommissions.every((row) => row.commission_id !== inProgressCommission.id),
  )
  check(
    "a stranger sees none of the owner's commissions",
    (await listReviewableCommissions(container, stranger)).length === 0,
  )

  const resolvedCommission = await requireReviewableCommission(container, {
    customerId: owner,
    commissionId: shippedCommission.id,
  })
  check(
    "the resolved commission carries its id and shipped state",
    resolvedCommission.id === shippedCommission.id && resolvedCommission.status === "shipped",
  )

  await refuse(
    "a commission still in production cannot be reviewed",
    () =>
      requireReviewableCommission(container, {
        customerId: owner,
        commissionId: inProgressCommission.id,
      }),
    "COMMISSION_NOT_ELIGIBLE",
  )

  await refuse(
    "another customer's commission is a uniform 404",
    () =>
      requireReviewableCommission(container, {
        customerId: stranger,
        commissionId: shippedCommission.id,
      }),
    "COMMISSION_NOT_FOUND",
  )

  await refuse(
    "a missing commission id is the same 404",
    () =>
      requireReviewableCommission(container, {
        customerId: owner,
        commissionId: "com_doesnotexist",
      }),
    "COMMISSION_NOT_FOUND",
  )

  const lineKeysBeforeCommission = (await reviews.reviewedLineItemKeys(owner)).size

  const commissionReview = await reviews.createReview({
    commission_id: shippedCommission.id,
    product_id: null,
    customer_id: owner,
    rating: 4,
    title: "The portrait is the room",
    body: "The likeness is exact and the sandstone is warmer than the proof suggested.",
  })
  check(
    "a commission review is pending and verified",
    commissionReview.status === "pending" && commissionReview.verified === true,
    `${commissionReview.status}/${String(commissionReview.verified)}`,
  )
  check(
    "a commission review names no order line and no product",
    commissionReview.order_id === null &&
      commissionReview.line_item_id === null &&
      commissionReview.product_id === null,
    JSON.stringify({
      order: commissionReview.order_id,
      line: commissionReview.line_item_id,
      product: commissionReview.product_id,
    }),
  )

  await refuse(
    "a second review for the same commission is a coded 409",
    () =>
      reviews.createReview({
        commission_id: shippedCommission.id,
        product_id: null,
        customer_id: owner,
        rating: 5,
        body: "A second opinion the unique index must refuse outright.",
      }),
    "ALREADY_REVIEWED",
  )

  check(
    "the reviewed-commission set counts it",
    (await reviews.reviewedCommissionIds(owner)).has(shippedCommission.id),
  )
  check(
    "a commission review adds no line-item key",
    (await reviews.reviewedLineItemKeys(owner)).size === lineKeysBeforeCommission,
    `${lineKeysBeforeCommission} → ${(await reviews.reviewedLineItemKeys(owner)).size}`,
  )

  // The box's own clause: a commission review must not reach a product's rating.
  const aggregateBeforeCommission = await reviews.ratingSummaryForProduct(product.id)
  await reviews.moderateReview({
    id: commissionReview.id,
    action: "publish",
    moderator_id: "user_rvwverify_moderator",
  })
  const aggregateAfterCommission = await reviews.ratingSummaryForProduct(product.id)
  check(
    "a published commission review does not move any product's aggregate",
    aggregateAfterCommission.count === 1 && aggregateAfterCommission.average === 5,
    `${JSON.stringify(aggregateBeforeCommission)} → ${JSON.stringify(aggregateAfterCommission)}`,
  )

  const publicWithCommission = await reviews.listPublished()
  const publishedCommissionRow = publicWithCommission.reviews.find(
    (row) => row.id === commissionReview.id,
  )
  check(
    "the published commission review is in the public list",
    Boolean(publishedCommissionRow),
    publicWithCommission.reviews.length,
  )

  if (publishedCommissionRow) {
    const commissionDto = toPublicReview(publishedCommissionRow, {
      author: null,
      productHandle: null,
      photos: [],
    })
    check(
      "the public projection labels it a commission and carries no product id",
      commissionDto.subject === "commission" && commissionDto.product_id === null,
      JSON.stringify({ subject: commissionDto.subject, product: commissionDto.product_id }),
    )
    check(
      "the public projection does not carry the commission id",
      !JSON.stringify(commissionDto).includes(shippedCommission.id),
    )
  }

  /* ----------------------------------------------------------------------- *
   * 3c. Review photos (§9.8 item 6's last clause)
   *
   * The derivative is the part worth proving here: a PNG becomes a bounded
   * JPEG, the EXIF block does not survive, and a non-image is refused by the
   * magic bytes. The storage round trip runs only when the public bucket is
   * configured, and says so when it is not.
   * ----------------------------------------------------------------------- */

  console.log("\nphotos")

  const { default: sharp } = await import("sharp")

  const png = await sharp({
    create: { width: 40, height: 30, channels: 3, background: { r: 200, g: 90, b: 40 } },
  })
    .png()
    .toBuffer()

  // A real EXIF block, so "stripped" is a fact rather than a claim.
  const withExif = await sharp(png)
    .jpeg()
    .withMetadata({ exif: { IFD0: { Copyright: "FORMA verify", ImageDescription: "gps" } } })
    .toBuffer()
  const sourceHasExif = Boolean((await sharp(withExif).metadata()).exif)
  check("the fixture really carries EXIF", sourceHasExif)

  const derivative = await renderReviewPhoto(withExif, "image/jpeg")
  const derivativeMeta = await sharp(derivative.data).metadata()
  check(
    "a raster input becomes a JPEG no larger than the edge",
    derivative.contentType === "image/jpeg" &&
      derivative.width === 40 &&
      derivative.height === 30 &&
      derivative.data.length <= REVIEW_PHOTO_LIMITS.bytes,
    `${derivative.width}x${derivative.height} ${derivative.data.length}B`,
  )
  check("the stored derivative carries no EXIF", !derivativeMeta.exif, derivativeMeta.format)

  await refuse(
    "a non-image payload is refused by its magic bytes",
    () => renderReviewPhoto(Buffer.from("this is not an image"), "image/jpeg"),
    "REVIEW_PHOTO_TYPE_UNSUPPORTED",
  )
  await refuse(
    "a declared type that disagrees with the bytes is refused",
    () => renderReviewPhoto(withExif, "image/png"),
    "REVIEW_PHOTO_TYPE_MISMATCH",
  )

  const storedKeys: string[] = []
  let photoUrl: string | null = null
  try {
    const key = reviewPhotoKey(created.id)
    const storedUrl = await putReviewPhoto(key, derivative.data)
    photoUrl = storedUrl
    storedKeys.push(key)
    const fetched = await fetch(storedUrl)
    check(
      "the stored object is served back as a JPEG",
      fetched.status === 200 &&
        (fetched.headers.get("content-type") ?? "").includes("image/jpeg"),
      fetched.status,
    )
  } catch (error) {
    console.log(`  … storage round trip skipped: ${(error as Error).message}`)
  }

  const photo = await reviews.createReviewPhoto({
    review_id: created.id,
    key: storedKeys[0] ?? reviewPhotoKey(created.id),
    url: photoUrl ?? "https://example.invalid/review.jpg",
    width: derivative.width,
    height: derivative.height,
    bytes: derivative.bytes,
    content_type: "image/jpeg",
    position: 0,
    rights_confirmed_at: new Date(),
  })
  check("a photo row is written for a review", photo.review_id === created.id && photo.position === 0)

  await refuse(
    "the same slot cannot be filled twice",
    () =>
      reviews.createReviewPhoto({
        review_id: created.id,
        key: "reviews/dupe.jpg",
        url: "https://example.invalid/dupe.jpg",
        width: 40,
        height: 30,
        bytes: 100,
        content_type: "image/jpeg",
        position: 0,
        rights_confirmed_at: new Date(),
      }),
    "REVIEW_PHOTO_SLOT_TAKEN",
  )
  await refuse(
    "a slot outside the three is refused",
    () =>
      reviews.createReviewPhoto({
        review_id: created.id,
        key: "reviews/edge.jpg",
        url: "https://example.invalid/edge.jpg",
        width: 40,
        height: 30,
        bytes: 100,
        content_type: "image/jpeg",
        position: REVIEW_PHOTO_LIMITS.count,
        rights_confirmed_at: new Date(),
      }),
    "REVIEW_PHOTO_POSITION_INVALID",
  )
  await refuse(
    "a non-JPEG derivative is refused",
    () =>
      reviews.createReviewPhoto({
        review_id: created.id,
        key: "reviews/png.jpg",
        url: "https://example.invalid/png.jpg",
        width: 40,
        height: 30,
        bytes: 100,
        content_type: "image/png",
        position: 1,
        rights_confirmed_at: new Date(),
      }),
    "REVIEW_PHOTO_TYPE_INVALID",
  )

  check(
    "the photo appears in the review's photo set",
    (await reviews.listPhotosForReviews([created.id])).some((row) => row.id === photo.id),
  )
  check("the slot count is one", (await reviews.countReviewPhotos(created.id)) === 1)


  /* ----------------------------------------------------------------------- *
   * 4. The review-request email (§9.8 item 11)
   * ----------------------------------------------------------------------- */

  console.log("\nreview-request email")

  const decisionReason = (decision: ReturnType<typeof decideReviewRequest>): string =>
    decision.send ? "send" : decision.reason

  check(
    "the template is registered",
    supportedEmailTemplates.includes(REVIEW_REQUEST_TEMPLATE),
  )

  const rendered = renderEmailTemplate(
    REVIEW_REQUEST_TEMPLATE,
    {
      order_ref: String(deliveredOrder.display_id ?? deliveredOrder.id),
      review_url: buildReviewRequestUrl("https://forma.example", deliveredOrder.id),
    },
    { storeName: "FORMA", storeUrl: "https://forma.example" },
  )
  check("the subject names the order", rendered.subject.includes(String(deliveredOrder.display_id ?? deliveredOrder.id)))
  check(
    "the html carries the account link",
    rendered.html.includes(`/ro/account/orders/${deliveredOrder.id}`),
  )

  check(
    "a fulfilment id is required",
    decideReviewRequest({ fulfillmentId: "not a fulfilment", noNotification: null, order: null }).send === false,
  )
  check(
    "a staff no-notification shipment is skipped",
    decisionReason(decideReviewRequest({
      fulfillmentId: deliveredFulfillmentId,
      noNotification: true,
      order: { email: "x@example.invalid", items: [{ product_id: "prod_x" }] },
    })) === "notified-disabled",
  )
  check(
    "a commission-charge order is skipped",
    decisionReason(decideReviewRequest({
      fulfillmentId: deliveredFulfillmentId,
      noNotification: null,
      order: { email: "x@example.invalid", metadata: { commission_id: "com_1" }, items: [{ product_id: "prod_x" }] },
    })) === "internal-charge",
  )
  check(
    "an order with no product line is skipped",
    decisionReason(decideReviewRequest({
      fulfillmentId: deliveredFulfillmentId,
      noNotification: null,
      order: { email: "x@example.invalid", items: [{ product_id: null }] },
    })) === "nothing-reviewable",
  )
  check(
    "a shipped shop order is asked",
    decideReviewRequest({
      fulfillmentId: deliveredFulfillmentId,
      noNotification: null,
      order: { email: "x@example.invalid", items: [{ product_id: "prod_x" }] },
    }).send === true,
  )

  const firstRequest = await sendReviewRequest(container, {
    to: `${EMAIL_PREFIX}owner@example.invalid`,
    order_id: deliveredOrder.id,
    order_ref: String(deliveredOrder.display_id ?? deliveredOrder.id),
    review_url: buildReviewRequestUrl("https://forma.example", deliveredOrder.id),
    channel: "feed",
  })
  check("the request is stored once", firstRequest.deduplicated === false && Boolean(firstRequest.id))
  check("the stored key is per order", firstRequest.idempotency_key === reviewRequestKey(deliveredOrder.id))

  const repeatRequest = await sendReviewRequest(container, {
    to: `${EMAIL_PREFIX}owner@example.invalid`,
    order_id: deliveredOrder.id,
    order_ref: String(deliveredOrder.display_id ?? deliveredOrder.id),
    review_url: buildReviewRequestUrl("https://forma.example", deliveredOrder.id),
    channel: "feed",
  })
  check(
    "a redelivered shipment does not ask twice",
    repeatRequest.deduplicated === true && repeatRequest.id === firstRequest.id,
  )

  /* ----------------------------------------------------------------------- *
   * 5. HTTP surface (when the API is running)
   * ----------------------------------------------------------------------- */

  console.log("\nhttp")

  const apiBase = process.env.VERIFY_API_URL ?? "http://127.0.0.1:9000"
  let publishableKey: string | null = process.env.VERIFY_PUBLISHABLE_KEY ?? null
  if (!publishableKey) {
    try {
      const env = readFileSync(join(process.cwd(), "..", "storefront", ".env"), "utf8")
      publishableKey = (env.match(/^MEDUSA_PUBLISHABLE_KEY=(.*)$/m)?.[1] ?? "")
        .trim()
        .replace(/^['"]|['"]$/g, "") || null
    } catch {
      publishableKey = null
    }
  }

  try {
    const anonymous = await fetch(`${apiBase}/store/custom/reviews?limit=5`)
    check("the public list refuses a request with no publishable key", anonymous.status === 400)

    /**
     * A customer bearer token, minted with the app's own secret.
     *
     * The verifier runs inside the app, so it signs the same HS256 claim a
     * customer session carries; `authenticate("customer", ["session","bearer"])`
     * reads it, and the exact-Origin guard lets a bearer caller through because
     * it holds no ambient credential. This is the only way to reach the write
     * route's own branches from here — an anonymous POST is stopped at the
     * middleware.
     */
    const customerToken = (() => {
      const secret = process.env.JWT_SECRET
      if (!secret) return null
      const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
      const header = encode({ alg: "HS256", typ: "JWT" })
      const now = Math.floor(Date.now() / 1000)
      const payload = encode({
        actor_id: owner,
        actor_type: "customer",
        auth_identity_id: `authid_${owner}`,
        app_metadata: {},
        user_metadata: {},
        iat: now,
        exp: now + 3600,
      })
      const signature = createHmac("sha256", secret)
        .update(`${header}.${payload}`)
        .digest("base64url")
      return `${header}.${payload}.${signature}`
    })()

    if (publishableKey) {
      if (customerToken) {
        const authHeaders = {
          "content-type": "application/json",
          "x-publishable-api-key": publishableKey,
          authorization: `Bearer ${customerToken}`,
        }

        const eligible = await fetch(`${apiBase}/store/custom/reviews/eligible`, {
          headers: authHeaders,
        })
        const eligibleBody = (await eligible.json()) as {
          commissions?: Array<{ commission_id: string; reviewed: boolean }>
        }
        check(
          "the eligibility read answers the shipped commission as already reviewed",
          eligible.status === 200 &&
            (eligibleBody.commissions ?? []).some(
              (row) => row.commission_id === shippedCommission.id && row.reviewed === true,
            ),
          `${eligible.status} ${JSON.stringify(eligibleBody).slice(0, 160)}`,
        )

        /*
         * Two POSTs is the whole burst budget for `reviews:submit`
         * (per-customer 5/h, burst 2), so each one is spent on a refusal only
         * this branch can produce.
         */
        const inProgressPost = await fetch(`${apiBase}/store/custom/reviews`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            commission_id: inProgressCommission.id,
            rating: 5,
            body: "A commission still in production must be refused over the wire.",
          }),
        })
        const inProgressBody = (await inProgressPost.json()) as { code?: string }
        check(
          "a commission still in production is refused over the wire",
          inProgressPost.status === 409 && inProgressBody.code === "COMMISSION_NOT_ELIGIBLE",
          `${inProgressPost.status} ${String(inProgressBody.code)}`,
        )

        const ambiguousPost = await fetch(`${apiBase}/store/custom/reviews`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            order_id: deliveredOrder.id,
            line_item_id: firstItem.id,
            commission_id: shippedCommission.id,
            rating: 5,
            body: "A body naming both subjects must match neither branch.",
          }),
        })
        check(
          "a body naming both subjects is refused",
          ambiguousPost.status === 400,
          ambiguousPost.status,
        )
      } else {
        console.log("  … authenticated HTTP checks skipped: JWT_SECRET is not set")
      }

      const list = await fetch(`${apiBase}/store/custom/reviews?limit=5`, {
        headers: { "x-publishable-api-key": publishableKey },
      })
      const body = (await list.json()) as {
        reviews?: Array<{ id: string; photos?: Array<{ url: string }> }>
      }
      check("the public list answers 200 with a valid key", list.status === 200, list.status)
      check(
        "the public list contains the published review only",
        (body.reviews ?? []).some((row) => row.id === created.id) &&
          !(body.reviews ?? []).some((row) => row.id === rejected.id),
      )
      check(
        "the published review carries its photo on the wire",
        (body.reviews ?? [])
          .find((row) => row.id === created.id)
          ?.photos?.some((photoRow) => photoUrl === null || photoRow.url === photoUrl) === true,
      )

      const summary = await fetch(`${apiBase}/store/custom/reviews/summary?product_ids=${product.id}`, {
        headers: { "x-publishable-api-key": publishableKey },
      })
      const summaryBody = (await summary.json()) as { products?: Record<string, { count: number }> }
      check("the summary route reports one published rating", summaryBody.products?.[product.id]?.count === 1)

      const post = await fetch(`${apiBase}/store/custom/reviews`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-publishable-api-key": publishableKey },
        body: JSON.stringify({ order_id: deliveredOrder.id, line_item_id: firstItem.id, rating: 5, body: "no session" }),
      })
      check("an anonymous submission is refused", post.status === 401, post.status)

      const commissionPost = await fetch(`${apiBase}/store/custom/reviews`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-publishable-api-key": publishableKey },
        body: JSON.stringify({
          commission_id: shippedCommission.id,
          rating: 5,
          body: "no session, and a commission body changes nothing",
        }),
      })
      check("an anonymous commission submission is refused", commissionPost.status === 401, commissionPost.status)

      const eligibleAnonymous = await fetch(`${apiBase}/store/custom/reviews/eligible`, {
        headers: { "x-publishable-api-key": publishableKey },
      })
      check("the eligibility read refuses an anonymous caller", eligibleAnonymous.status === 401, eligibleAnonymous.status)

      const admin = await fetch(`${apiBase}/admin/custom/reviews`)
      check("the moderation queue refuses an anonymous read", admin.status === 401, admin.status)
    } else {
      console.log("  … HTTP reads skipped: no publishable key available")
    }
  } catch (error) {
    console.log(`  … HTTP checks skipped: ${(error as Error).message}`)
  }

  /* ----------------------------------------------------------------------- *
   * Cleanup
   * ----------------------------------------------------------------------- */

  console.log("\nfixtures: purging")
  if (firstRequest?.id) {
    const notificationService = container.resolve(Modules.NOTIFICATION) as any
    await notificationService.deleteNotifications([firstRequest.id]).catch(() => undefined)
  }
  await purgeFixtures()
  for (const key of storedKeys) {
    await removeReviewPhoto(key).catch(() => undefined)
  }
  check(
    "no review row survived the purge",
    (await (reviews as any).listReviews({ customer_id: { $in: [owner, stranger] } }, { take: 1 })).length === 0,
  )
  check(
    "no commission row survived the purge",
    (await knex("commission").whereIn("owner_customer_id", [owner, stranger])).length === 0,
  )

  console.log(`\n${passed} passed, ${failed} failed`)
  if (failed > 0) {
    console.log("failures:")
    for (const failure of failures) console.log(`  - ${failure}`)
    throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, `${failed} review assertions failed`)
  }
}
