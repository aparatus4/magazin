import { createHash, randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

import {
  QUOTE_MAX_PARSE_ATTEMPTS,
  QUOTE_TRANSITION_EDGES,
  QUOTE_TRANSITIONS,
  QuotePriceSnapshotSchema,
} from "@forma/contracts/quote"

import { QUOTES_MODULE } from "../modules/quotes"
import { fromMedusaAmount, toMedusaAmount } from "@forma/contracts/money"
import { QUOTE_TRANSITION_GUARDS } from "../modules/quotes/service"
import { clearQuoteCapabilitiesCache } from "../lib/quotes/capabilities"
import { clearQuotePricingBookCache } from "../modules/quotes/pricing"
import { quoteSnapshotSha256 } from "../lib/quotes/snapshot"
import { createMemoryMediaStorage } from "../lib/media/testing"
import { clearInjectedMediaServices, injectMediaServices } from "../lib/media"
import { createMemoryQuoteAnalysisQueue } from "../lib/quotes/testing"
import { injectQuoteAnalysisQueue } from "../lib/quotes/queue"
import { createQuoteWorkflow } from "../workflows/quotes/create-quote"
import { createQuoteUploadIntentWorkflow } from "../workflows/quotes/create-upload-intent"
import { finalizeQuoteUploadWorkflow } from "../workflows/quotes/finalize-upload"
import { acceptAnalysisResultWorkflow } from "../workflows/quotes/accept-analysis-result"
import { staffReviseQuoteWorkflow } from "../workflows/quotes/staff-revise-quote"
import { acceptQuoteWorkflow } from "../workflows/quotes/accept-quote"
import { convertQuoteToCartWorkflow } from "../workflows/quotes/convert-quote-to-cart"
import { expireQuoteWorkflow } from "../workflows/quotes/expire-quote"
import { deleteExpiredAssetsWorkflow } from "../workflows/quotes/delete-expired-assets"
import { enqueueAnalysisWorkflow } from "../workflows/quotes/enqueue-analysis"
import { recordAnalysisFailureWorkflow } from "../workflows/quotes/record-analysis-failure"
import { sendForReviewWorkflow } from "../workflows/quotes/send-for-review"
import { purgeRetainedAssetsWorkflow } from "../workflows/quotes/purge-retained-assets"
import { sendQuoteNotification } from "../lib/quotes/notifications/dispatch"
import {
  QUOTE_EMAIL_MOMENTS,
  QUOTE_EMAIL_TEMPLATES,
  QUOTE_NOTIFICATION_EVENT,
  buildQuoteAccountUrl,
  quoteNotificationKey,
} from "../lib/quotes/notifications/policy"
import {
  QUOTE_RETENTION_POLICY,
  isQuoteRetentionApproved,
  quoteRetentionCutoffs,
} from "../lib/quotes/retention"
import { supportedEmailTemplates } from "../modules/resend-notification/templates"
import expireQuoteOffers from "../jobs/expire-quote-offers"

/* eslint-disable no-console */

const OWNER_PREFIX = "cus_verify_quote"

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

/** A minimal binary STL: 84-byte header + one 50-byte facet. */
const makeStl = (): Buffer => {
  const body = Buffer.alloc(84 + 50, 0)
  body.writeUInt32LE(1, 80)
  return body
}

const PRICE = {
  schema_version: 1 as const,
  pricing_version: "verify-v1",
  currency_code: "ron",
  quantity: 1,
  volume_cm3: 12.5,
  machine_seconds: 3600,
  material_rate_minor_per_cm3: 200,
  machine_rate_minor_per_second: 1,
  // The engine's arithmetic, not a hand-picked total: 12.5 cm³ × 200 = 2,500
  // material, 3,600 machine, 0 post-processing, at a 100 % markup → 6,100 per
  // piece; the 5,000 setup fee is charged once per order → 11,100. The server
  // refuses any snapshot that does not reproduce its own sum.
  unit_minor: 6_100,
  total_minor: 11_100,
  setup_minor: 5_000,
  material_minor: 2_500,
  machine_minor: 3_600,
  postprocess_minor: 0,
  minimum_minor: 5_000,
  margin_bps: 10_000,
  rounding: "ceil_each_component_then_total" as const,
}

/**
 * `pnpm --dir apps/medusa verify:quotes`
 *
 * Static: the guard table covers every edge and every status is known.
 * Runtime: a drafted quote walks the whole pipeline — idempotent create, upload
 * intent, a measured finalize against an in-memory bucket and queue, a valid
 * analysis, manual pricing, acceptance, conversion to a server-priced cart —
 * with the refusals asserted beside each success: a foreign owner, an unknown
 * option, a tampered digest, a replayed job, a mismatched hash.
 *
 * Fixtures use the `cus_verify_quote` owner prefix and are purged at the start
 * and the end. The bucket and queue are in-memory doubles; that gap is named in
 * the summary rather than implied.
 */
export default async function verifyQuotes({ container }: ExecArgs) {
  const failures: string[] = []
  let passes = 0

  const pass = (name: string) => {
    passes += 1
    console.log(`  ok   ${name}`)
  }
  const fail = (name: string, detail: string) => {
    failures.push(`${name}: ${detail}`)
    console.error(`  FAIL ${name}: ${detail}`)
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

  const missingGuards = QUOTE_TRANSITION_EDGES.filter(
    (edge) => !QUOTE_TRANSITION_GUARDS[edge],
  )
  if (missingGuards.length === 0) pass(`one guard per edge (${QUOTE_TRANSITION_EDGES.length})`)
  else fail("guard coverage", missingGuards.join(", "))

  const terminal = (["converted", "expired", "cancelled", "rejected"] as const).filter(
    (status) => QUOTE_TRANSITIONS[status].length > 0,
  )
  if (terminal.length === 0) pass("terminal statuses have no outgoing edge")
  else fail("terminal statuses", terminal.join(", "))

  if (QUOTE_TRANSITIONS.draft.includes("upload_pending")) pass("draft opens on upload")
  else fail("draft transition", "missing draft>upload_pending")

  const workflowFiles = [
    "create-quote",
    "create-upload-intent",
    "finalize-upload",
    "enqueue-analysis",
    "record-analysis-failure",
    "accept-analysis-result",
    "calculate-estimate",
    "send-for-review",
    "staff-revise-quote",
    "accept-quote",
    "convert-quote-to-cart",
    "expire-quote",
    "delete-expired-assets",
  ]
  const srcDir = join(process.cwd(), "src")
  const missing = workflowFiles.filter(
    (file) => !existsSync(join(srcDir, "workflows/quotes", `${file}.ts`)),
  )
  if (missing.length === 0) pass(`all ${workflowFiles.length} quote workflow files exist`)
  else fail("workflow files", missing.join(","))

  /* ---------------------------------------------------------------- *
   * Runtime setup
   * ---------------------------------------------------------------- */

  process.env.QUOTE_CAPABILITIES_JSON = JSON.stringify(CAPABILITIES)
  clearQuoteCapabilitiesCache()

  const storage = createMemoryMediaStorage()
  const queue = createMemoryQuoteAnalysisQueue()
  injectMediaServices({ storage, queue: undefined, intentSecret: "v".repeat(48) })
  injectQuoteAnalysisQueue(queue)

  const knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any
  const service = container.resolve(QUOTES_MODULE) as any

  const purgeFixtures = async () => {
    const rows: { id: string }[] = await knex("quote")
      .select("id")
      .whereLike("owner_customer_id", `${OWNER_PREFIX}%`)
    const ids = rows.map((row) => row.id)
    if (ids.length === 0) return
    await knex("customer_customer_quotes_quote").whereIn("quote_id", ids).del()
    await knex("quotes_quote_cart_cart").whereIn("quote_id", ids).del()
    await knex("quotes_quote_order_order").whereIn("quote_id", ids).del()
    await knex("quote_event").whereIn("quote_id", ids).del()
    await knex("quote_analysis").whereIn("quote_id", ids).del()
    await knex("quote_asset").whereIn("quote_id", ids).del()
    await knex("quote").whereIn("id", ids).del()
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
    if (failures.length > 0) throw new Error(`verify:quotes found ${failures.length} problem(s)`)
    console.log("verify:quotes OK (static)")
    return
  }

  await purgeFixtures()

  // The conversion path creates a real cart, and the cart module validates the
  // customer exists. The id keeps the fixture prefix so the purge finds every
  // row the run creates; the customer itself is deleted at the end.
  const owner = `${OWNER_PREFIX}_${Date.now()}`
  const customerService = container.resolve(Modules.CUSTOMER) as any
  const existingCustomer = await customerService
    .retrieveCustomer(owner)
    .catch(() => null)
  if (!existingCustomer) {
    await customerService.createCustomers([
      { id: owner, email: `${owner}@example.test` },
    ])
  }
  const customer = { kind: "customer" as const, id: owner, roles: [] as any[] }
  const stranger = { kind: "customer" as const, id: `${owner}_stranger`, roles: [] as any[] }
  const finance = { kind: "user" as const, id: "user_verify_finance", roles: ["finance"] as any[] }

  /** Runs a workflow and returns its result, or throws the first coded error. */
  const run = async (workflow: any, input: unknown): Promise<any> => {
    const outcome = await workflow(container).run({ input, throwOnError: false })
    if (outcome.errors?.length) throw outcome.errors[0].error
    if (!outcome.result) throw new Error("workflow returned no result")
    return outcome.result
  }

  const quoteInput = {
    process_key: "fdm",
    material_key: "pla",
    finish_key: "matte",
    quantity: 1,
    layer_height_mm: 0.2,
  }

  let quote: any
  let quoteId = ""
  let assetId = ""
  let jobId = ""
  let sha256 = ""

  await check("create opens draft v1 r1", async () => {
    quote = await run(createQuoteWorkflow as any, {
      ...quoteInput,
      owner_customer_id: owner,
      actor: customer,
      idempotency_key: `verify-${Date.now()}`,
    })
    quoteId = quote.quote.id
    if (quote.quote.status !== "draft") throw new Error(`status ${quote.quote.status}`)
    if (quote.quote.aggregate_version !== 1 || quote.quote.spec_revision !== 1) {
      throw new Error("counters not 1/1")
    }
    const events = await service.listEventsFor(quoteId)
    if (events.length !== 1 || events[0].event_type !== "quote_created") {
      throw new Error(`event trail ${events.map((e: any) => e.event_type).join(",")}`)
    }
  })

  await check("an idempotent create returns the same draft", async () => {
    const key = `verify-same-${Date.now()}`
    const first = await run(createQuoteWorkflow as any, {
      ...quoteInput,
      owner_customer_id: owner,
      actor: customer,
      idempotency_key: key,
    })
    const second = await run(createQuoteWorkflow as any, {
      ...quoteInput,
      owner_customer_id: owner,
      actor: customer,
      idempotency_key: key,
    })
    if (first.quote.id !== second.quote.id) throw new Error("a second draft was created")
    // Leave no extra row: the replay's draft is purged, the survivor stays for
    // the expiry sweep below.
    await service.purgeQuoteDraft(first.quote.id)
  })

  await refuse(
    "an unknown option is refused by code",
    () =>
      run(createQuoteWorkflow as any, {
        ...quoteInput,
        process_key: "resin",
        owner_customer_id: owner,
        actor: customer,
      }),
    "UNKNOWN_PROCESS",
  )

  await refuse(
    "a customer cannot open a quote for someone else",
    () =>
      run(createQuoteWorkflow as any, {
        ...quoteInput,
        owner_customer_id: owner,
        actor: stranger,
      }),
    "QUOTE_OWNER_MISMATCH",
  )

  await check("an upload intent reserves one staging key", async () => {
    const intent = await run(createQuoteUploadIntentWorkflow as any, {
      quote_id: quoteId,
      actor: customer,
      display_filename: "../../etc/passwd.stl",
      request: {
        extension: "stl",
        byte_size: 134,
        declared_content_type: "model/stl",
        client_sha256: undefined,
      },
    })
    assetId = intent.asset.id
    if (intent.asset.state !== "intent") throw new Error(`state ${intent.asset.state}`)
    if (intent.asset.original_filename.includes("/")) throw new Error("filename not sanitised")
    if (intent.intent.required_headers["content-type"] !== "model/stl") {
      throw new Error("content type not canonical")
    }
    const fresh = await service.retrieveQuoteOrThrow(quoteId)
    if (fresh.status !== "upload_pending") throw new Error(`quote ${fresh.status}`)
    storage.simulateBrowserUpload({
      key: intent.asset.staging_key!,
      body: makeStl(),
      contentType: "model/stl",
      intentToken: intent.intent.upload_token,
      claimedByteSize: 134,
    })
  })

  await refuse(
    "a declared content type that disagrees is refused",
    () =>
      run(createQuoteUploadIntentWorkflow as any, {
        quote_id: quoteId,
        actor: customer,
        display_filename: "model.stl",
        request: {
          extension: "stl",
          byte_size: 1024,
          declared_content_type: "image/png",
        },
      }),
    "CONTENT_TYPE_MISMATCH",
  )

  await check("finalize measures, quarantines and enqueues once", async () => {
    const finalized = await run(finalizeQuoteUploadWorkflow as any, {
      quote_id: quoteId,
      asset_id: assetId,
      actor: customer,
      claim: { claimed_byte_size: 134 },
    })
    if (finalized.asset.state !== "processing") {
      throw new Error(`asset ${finalized.asset.state}`)
    }
    if (finalized.quote.status !== "processing") {
      throw new Error(`quote ${finalized.quote.status}`)
    }
    if (finalized.asset.byte_size !== 134) throw new Error("byte size not measured")
    sha256 = finalized.asset.sha256
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error("bad sha")
    if (queue.jobs.length !== 1) throw new Error(`${queue.jobs.length} jobs`)
    jobId = queue.jobs[0].job_id
    const payload = queue.jobs[0] as unknown as Record<string, unknown>
    const keys = Object.keys(payload).sort()
    if (keys.join(",") !== "asset_id,job_id,object_key,quote_id,sha256,spec_revision") {
      throw new Error(`payload keys ${keys.join(",")}`)
    }
    // The value matters as much as the key set: this one string is what the
    // supervisor will read, so it must be the row's own quarantine key.
    if (payload.object_key !== finalized.asset.quarantine_key) {
      throw new Error("payload object_key is not the finalized row's quarantine key")
    }
    if (!String(payload.object_key).startsWith(`v1/quotes/${quoteId}/`)) {
      throw new Error("payload object_key is not under this quote")
    }
  })

  await check("a finalize replay answers the stored state", async () => {
    const replay = await run(finalizeQuoteUploadWorkflow as any, {
      quote_id: quoteId,
      asset_id: assetId,
      actor: customer,
      claim: { claimed_byte_size: 134 },
    })
    if (!replay.already_finalized) throw new Error("not treated as a replay")
    if (queue.jobs.length !== 1) throw new Error("a replay enqueued a second job")
  })

  await refuse(
    "a replay with a contradictory hash is refused",
    () =>
      run(finalizeQuoteUploadWorkflow as any, {
        quote_id: quoteId,
        asset_id: assetId,
        actor: customer,
        claim: {
          claimed_byte_size: 134,
          client_sha256_claim: "0".repeat(64),
        },
      }),
    "CHECKSUM_MISMATCH",
  )

  const analysis = {
    schema_version: 1,
    job_id: jobId,
    asset_id: assetId,
    spec_revision: 1,
    input_sha256: sha256,
    parser_version: "1.0.0",
    result: "review_required",
    unit: "mm",
    bounds_mm: { x: 40, y: 30, z: 20 },
    volume_mm3: 12_500,
    vertex_count: 1200,
    triangle_count: 2400,
    component_count: 2,
    watertight: false,
    manifold: true,
    // Out of canonical order on purpose; the sink stores the contract's order.
    reasons: ["multi_shell", "open_shell"],
  }

  await check("a review-required result lands in review with no invented price", async () => {
    const accepted = await run(acceptAnalysisResultWorkflow as any, { result: analysis })
    if (accepted.persisted.replayed) throw new Error("fresh result treated as replay")
    const fresh = await service.retrieveQuoteOrThrow(quoteId)
    if (fresh.status !== "review_required") throw new Error(`quote ${fresh.status}`)
    if (fresh.total_minor !== null) throw new Error("a price was invented")
    const latest = await service.retrieveLatestAnalysis(quoteId)
    if (!latest || latest.parser_version !== "1.0.0") throw new Error("analysis not stored")
    if (latest.triangle_count !== 2400) throw new Error("geometry not stored")
    const reasons = JSON.stringify(latest.review_reasons)
    if (reasons !== JSON.stringify(["open_shell", "multi_shell"])) {
      throw new Error(`reasons not stored canonically: ${reasons}`)
    }
  })

  await check("the same job replays on the same row", async () => {
    const replay = await run(acceptAnalysisResultWorkflow as any, { result: analysis })
    if (!replay.persisted.replayed) throw new Error("not a replay")
    const rows = await service.listAnalysesFor(quoteId)
    if (rows.length !== 1) throw new Error(`${rows.length} analysis rows`)
  })

  await refuse(
    "the same job with different evidence is refused",
    () =>
      run(acceptAnalysisResultWorkflow as any, {
        result: { ...analysis, input_sha256: "1".repeat(64) },
      }),
    "ANALYSIS_RESULT_CONFLICT",
  )

  await check("staff price sends an exact revision and digest", async () => {
    const fresh = await service.retrieveQuoteOrThrow(quoteId)
    const priced = await run(staffReviseQuoteWorkflow as any, {
      quote_id: quoteId,
      actor: finance,
      snapshot: PRICE,
      expires_at: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
      expected_aggregate_version: fresh.aggregate_version,
    })
    if (priced.quote.status !== "sent") throw new Error(`status ${priced.quote.status}`)
    if (priced.quote.spec_revision !== 2) throw new Error("revision did not move")
    if (priced.quote.total_minor !== PRICE.total_minor) throw new Error("total not stored")
    if (!/^[a-f0-9]{64}$/.test(priced.snapshot_sha256)) throw new Error("bad digest")
    if (!QuotePriceSnapshotSchema.safeParse(priced.quote.pricing_snapshot).success) {
      throw new Error("stored snapshot does not parse")
    }
  })

  await check("the customer accepts exactly what they were shown", async () => {
    const fresh = await service.retrieveQuoteOrThrow(quoteId)
    const accepted = await run(acceptQuoteWorkflow as any, {
      quote_id: quoteId,
      actor: customer,
      request: {
        expected_aggregate_version: fresh.aggregate_version,
        accepted_spec_revision: fresh.spec_revision,
        snapshot_sha256: fresh.snapshot_sha256,
      },
    })
    if (accepted.quote.status !== "accepted") throw new Error(`status ${accepted.quote.status}`)
    if (!accepted.quote.accepted_at) throw new Error("no accepted_at")
  })

  await refuse(
    "a system actor other than the checkout cannot convert an accepted quote",
    async () =>
      service.markQuoteConverted({
        quote_id: quoteId,
        expected_aggregate_version: (
          await service.retrieveQuoteOrThrow(quoteId)
        ).aggregate_version,
        actor: { kind: "user", id: "user_verify_converter", roles: ["ops"] as any },
      }),
    "FORBIDDEN_ACTOR",
  )

  await refuse(
    "a foreign customer cannot convert someone else's accepted quote",
    async () =>
      service.markQuoteConverted({
        quote_id: quoteId,
        expected_aggregate_version: (
          await service.retrieveQuoteOrThrow(quoteId)
        ).aggregate_version,
        actor: { kind: "customer", id: "cus_someone_else", roles: [] as any },
      }),
    "QUOTE_NOT_FOUND",
  )

  await check("conversion builds one server-priced cart", async () => {
    const fresh = await service.retrieveQuoteOrThrow(quoteId)
    const converted = await run(convertQuoteToCartWorkflow as any, {
      quote_id: quoteId,
      actor: customer,
    })
    if (converted.quote.status !== "converted") throw new Error(`status ${converted.quote.status}`)
    if (!converted.cart_id) throw new Error("no cart")
    const { data } = await (container.resolve(ContainerRegistrationKeys.QUERY) as any).graph({
      entity: "cart",
      fields: ["id", "item_total", "items.unit_price", "items.quantity", "items.metadata"],
      filters: { id: converted.cart_id },
    })
    const item = data[0]?.items?.find((row: { metadata?: Record<string, unknown> }) => row.metadata?.quote_id === quoteId)
    if (!item) throw new Error("no line item")
    // Absolute: the line is the accepted unit price in Medusa's major units,
    // and the cart's item total reproduces the accepted total (unit × quantity
    // plus the one-off setup line).
    if (fromMedusaAmount(item.unit_price) !== PRICE.unit_minor) {
      throw new Error(`unit ${fromMedusaAmount(item.unit_price)} bani, expected ${PRICE.unit_minor}`)
    }
    if (fromMedusaAmount(data[0].item_total) !== PRICE.total_minor) {
      throw new Error(`item total ${fromMedusaAmount(data[0].item_total)}, expected ${PRICE.total_minor}`)
    }
    if (item.metadata?.quote_id !== quoteId) throw new Error("metadata quote_id missing")
    if (item.metadata?.accepted_spec_revision !== 2) throw new Error("metadata revision wrong")
  })

  await check("a conversion replay returns the same cart", async () => {
    const before = await knex("quotes_quote_cart_cart").where({ quote_id: quoteId }).select("cart_id")
    const again = await run(convertQuoteToCartWorkflow as any, {
      quote_id: quoteId,
      actor: customer,
    })
    const after = await knex("quotes_quote_cart_cart").where({ quote_id: quoteId }).select("cart_id")
    if (before.length !== after.length) throw new Error("a second cart was linked")
    if (!again.cart_id) throw new Error("no cart on replay")
  })

  await check("an expired offer is swept, not accepted", async () => {
    const expiring = await run(createQuoteWorkflow as any, {
      ...quoteInput,
      owner_customer_id: owner,
      actor: customer,
    })
    await knex("quote")
      .where({ id: expiring.quote.id })
      .update({
        status: "sent",
        aggregate_version: 2,
        spec_revision: 2,
        total_minor: PRICE.total_minor,
        pricing_version: PRICE.pricing_version,
        pricing_snapshot: JSON.stringify(PRICE),
        snapshot_sha256: createHash("sha256").update("verify").digest("hex"),
        expires_at: new Date(Date.now() - 60_000),
      })
    const sweep = await run(expireQuoteWorkflow as any, {
      cutoff: new Date(Date.now() - 30_000),
    })
    if (!sweep.quote_ids.includes(expiring.quote.id)) throw new Error("quote not swept")
    const fresh = await service.retrieveQuoteOrThrow(expiring.quote.id)
    if (fresh.status !== "expired") throw new Error(`status ${fresh.status}`)
  })

  await check("an abandoned intent is purged and tombstoned", async () => {
    const abandoned = await run(createQuoteWorkflow as any, {
      ...quoteInput,
      owner_customer_id: owner,
      actor: customer,
    })
    const intent = await run(createQuoteUploadIntentWorkflow as any, {
      quote_id: abandoned.quote.id,
      actor: customer,
      display_filename: "model.stl",
      request: { extension: "stl", byte_size: 134 },
    })
    storage.simulateBrowserUpload({
      key: intent.asset.staging_key!,
      body: makeStl(),
      contentType: "model/stl",
      intentToken: intent.intent.upload_token,
      claimedByteSize: 134,
    })
    await knex("quote_asset")
      .where({ id: intent.asset.id })
      .update({ intent_expires_at: new Date(Date.now() - 60_000) })
    const swept = await run(deleteExpiredAssetsWorkflow as any, {
      cutoff: new Date(Date.now() - 30_000),
    })
    if (swept.expired_assets < 1) throw new Error("nothing expired")
    if (storage.bucket("staging").has(intent.asset.staging_key!)) {
      throw new Error("staging object survived")
    }
    const row = await service.retrieveAssetOrThrow(intent.asset.id)
    if (row.state !== "deleted") throw new Error(`state ${row.state}`)
  })

  await check("a replaced intent's staging bytes are swept, not stranded", async () => {
    // The replacement path marks the prior intent `abandoned` and leaves its
    // staging object alone — a browser PUT that landed first. Nothing selects an
    // abandoned row except the expiry sweep (finalize refuses it, the restore
    // gate is scoped to commissions), so this is the regression test for that
    // sweep including `abandoned` in its state list.
    const replaced = await run(createQuoteWorkflow as any, {
      ...quoteInput,
      owner_customer_id: owner,
      actor: customer,
    })
    const first = await run(createQuoteUploadIntentWorkflow as any, {
      quote_id: replaced.quote.id,
      actor: customer,
      display_filename: "model.stl",
      request: { extension: "stl", byte_size: 134 },
    })
    storage.simulateBrowserUpload({
      key: first.asset.staging_key!,
      body: makeStl(),
      contentType: "model/stl",
      intentToken: first.intent.upload_token,
      claimedByteSize: 134,
    })
    const second = await run(createQuoteUploadIntentWorkflow as any, {
      quote_id: replaced.quote.id,
      actor: customer,
      display_filename: "model.stl",
      request: { extension: "stl", byte_size: 134 },
    })
    if (second.asset.id === first.asset.id) throw new Error("the second intent reused the first row")

    const abandoned = await service.retrieveAssetOrThrow(first.asset.id)
    if (abandoned.state !== "abandoned") throw new Error(`state ${abandoned.state}`)
    if (!storage.bucket("staging").has(first.asset.staging_key!)) {
      throw new Error("the upload was not in staging to begin with")
    }

    // Its own expiry, reached: the sweep must collect it *as abandoned*.
    await knex("quote_asset")
      .where({ id: first.asset.id })
      .update({ intent_expires_at: new Date(Date.now() - 60_000) })
    const swept = await run(deleteExpiredAssetsWorkflow as any, {
      cutoff: new Date(Date.now() - 30_000),
    })
    if (swept.expired_assets < 1) throw new Error("nothing expired")
    if (storage.bucket("staging").has(first.asset.staging_key!)) {
      throw new Error("an abandoned intent's staging object survived the sweep")
    }
    const after = await service.retrieveAssetOrThrow(first.asset.id)
    if (after.state !== "deleted") throw new Error(`state ${after.state}`)
  })

  await check("a fourth parse attempt is refused by the counter", async () => {
    if (QUOTE_MAX_PARSE_ATTEMPTS !== 3) throw new Error("attempt budget changed")
    const freshQuote = await run(createQuoteWorkflow as any, {
      ...quoteInput,
      owner_customer_id: owner,
      actor: customer,
    })
    const intent = await run(createQuoteUploadIntentWorkflow as any, {
      quote_id: freshQuote.quote.id,
      actor: customer,
      display_filename: "model.stl",
      request: { extension: "stl", byte_size: 134 },
    })
    storage.simulateBrowserUpload({
      key: intent.asset.staging_key!,
      body: makeStl(),
      contentType: "model/stl",
      intentToken: intent.intent.upload_token,
      claimedByteSize: 134,
    })
    await run(finalizeQuoteUploadWorkflow as any, {
      quote_id: freshQuote.quote.id,
      asset_id: intent.asset.id,
      actor: customer,
      claim: { claimed_byte_size: 134 },
    })
    await knex("quote_asset").where({ id: intent.asset.id }).update({ parse_attempt_count: 3 })
    await knex("quote").where({ id: freshQuote.quote.id }).update({ status: "processing" })
    await knex("quote_asset").where({ id: intent.asset.id }).update({ state: "retryable_error" })
    const outcome = (await run(enqueueAnalysisWorkflow as any, {
      quote_id: freshQuote.quote.id,
      asset_id: intent.asset.id,
    })) as any
    if (outcome.enqueued) throw new Error("a fourth attempt was enqueued")
    const rejected = await service.retrieveAssetOrThrow(intent.asset.id)
    if (rejected.state !== "rejected") throw new Error(`asset ${rejected.state}`)
    const quoteAfter = await service.retrieveQuoteOrThrow(freshQuote.quote.id)
    if (quoteAfter.status !== "rejected") throw new Error(`quote ${quoteAfter.status}`)
  })

  await check("a failed parse is retried twice, then rejected", async () => {
    const flaky = await run(createQuoteWorkflow as any, {
      ...quoteInput,
      owner_customer_id: owner,
      actor: customer,
    })
    const intent = await run(createQuoteUploadIntentWorkflow as any, {
      quote_id: flaky.quote.id,
      actor: customer,
      display_filename: "model.stl",
      request: { extension: "stl", byte_size: 134 },
    })
    storage.simulateBrowserUpload({
      key: intent.asset.staging_key!,
      body: makeStl(),
      contentType: "model/stl",
      intentToken: intent.intent.upload_token,
      claimedByteSize: 134,
    })
    await run(finalizeQuoteUploadWorkflow as any, {
      quote_id: flaky.quote.id,
      asset_id: intent.asset.id,
      actor: customer,
      claim: { claimed_byte_size: 134 },
    })
    const jobsBefore = queue.jobs.length

    const failOnce = async (code: string) => {
      const job = queue.jobs[queue.jobs.length - 1]
      return await run(recordAnalysisFailureWorkflow as any, {
        failure: {
          job_id: job.job_id,
          asset_id: intent.asset.id,
          spec_revision: 1,
          failure_code: code,
        },
      })
    }

    const first = await failOnce("timeout")
    if (first.terminal) throw new Error("first failure was terminal")
    if (!first.requeued) throw new Error("no retry was enqueued")
    const second = await failOnce("sandbox_exit")
    if (second.terminal) throw new Error("second failure was terminal")
    const third = await failOnce("resource_limit")
    if (!third.terminal) throw new Error("third failure was not terminal")
    const rejectedAsset = await service.retrieveAssetOrThrow(intent.asset.id)
    if (rejectedAsset.state !== "rejected") throw new Error(`asset ${rejectedAsset.state}`)
    const rejectedQuote = await service.retrieveQuoteOrThrow(flaky.quote.id)
    if (rejectedQuote.status !== "rejected") throw new Error(`quote ${rejectedQuote.status}`)
    if (rejectedAsset.parse_attempt_count !== 3) {
      throw new Error(`attempts ${rejectedAsset.parse_attempt_count}`)
    }
    if (queue.jobs.length - jobsBefore !== 2) {
      throw new Error(`${queue.jobs.length - jobsBefore} retries for three attempts`)
    }
  })

  await check("staff can route an estimate back to review", async () => {
    const routed = await run(createQuoteWorkflow as any, {
      ...quoteInput,
      owner_customer_id: owner,
      actor: customer,
    })
    await knex("quote").where({ id: routed.quote.id }).update({
      status: "estimated",
      aggregate_version: 2,
      spec_revision: 2,
      total_minor: PRICE.total_minor,
      pricing_version: PRICE.pricing_version,
      pricing_snapshot: JSON.stringify(PRICE),
      snapshot_sha256: createHash("sha256").update("verify").digest("hex"),
    })
    const reviewed = await run(sendForReviewWorkflow as any, {
      quote_id: routed.quote.id,
      expected_status: "estimated",
      expected_aggregate_version: 2,
      actor: { kind: "user", id: "user_verify_ops", roles: ["ops"] },
      reason: "verify run",
    })
    if (reviewed.quote.status !== "review_required") {
      throw new Error(`status ${reviewed.quote.status}`)
    }
    if (reviewed.quote.aggregate_version !== 3) throw new Error("version did not move")

    const draft = await run(createQuoteWorkflow as any, {
      ...quoteInput,
      owner_customer_id: owner,
      actor: customer,
    })
    await refuse(
      "a draft cannot jump straight to review",
      () =>
        run(sendForReviewWorkflow as any, {
          quote_id: draft.quote.id,
          expected_status: "draft",
          expected_aggregate_version: 1,
          actor: { kind: "user", id: "user_verify_ops", roles: ["ops"] },
        }),
      "ILLEGAL_TRANSITION",
    )
  })

  /* ---------------------------------------------------------------- *
   * Lifecycle: expiry, retention, emails (item 2578)
   * ---------------------------------------------------------------- */

  console.log("\nlifecycle: templates, expiry, retention and dispatch")

  await check("every quote moment has a registered template", async () => {
    const missing = QUOTE_EMAIL_MOMENTS.filter(
      (moment) => !supportedEmailTemplates.includes(QUOTE_EMAIL_TEMPLATES[moment]),
    )
    if (missing.length > 0) throw new Error(`unregistered: ${missing.join(",")}`)
  })

  await check("the notification key is quote + moment + revision", async () => {
    const key = quoteNotificationKey({
      quote_id: "01J9QUOTE0000000000000001",
      moment: "quote_sent",
      revision: 4,
    })
    if (key !== "01J9QUOTE0000000000000001:quote_sent:4") {
      throw new Error(`unexpected key ${key}`)
    }
  })

  await check("the account link is the authenticated account root", async () => {
    const url = buildQuoteAccountUrl("https://forma.test/")
    if (url !== "https://forma.test/ro/account") throw new Error(url)
  })

  await check("retention is off until legal approval", async () => {
    if (isQuoteRetentionApproved({ QUOTE_RETENTION_APPROVED: "true" }) !== true) {
      throw new Error("true did not enable the sweep")
    }
    if (isQuoteRetentionApproved({ QUOTE_RETENTION_APPROVED: "TRUE" }) !== false) {
      throw new Error("a non-exact value enabled the sweep")
    }
    if (isQuoteRetentionApproved({}) !== false) {
      throw new Error("the default is not off")
    }
  })

  await check("the sweep uses the plan's K-table cutoffs", async () => {
    const now = new Date("2026-12-03T12:00:00.000Z")
    const cutoffs = quoteRetentionCutoffs(now)
    const days = (now.getTime() - cutoffs.rejected_before.getTime()) / 86_400_000
    if (Math.abs(days - QUOTE_RETENTION_POLICY.rejected_days) > 0.01) {
      throw new Error(`rejected cutoff is ${days} days`)
    }
    const converted = cutoffs.converted_before
    const months =
      (now.getUTCFullYear() - converted.getUTCFullYear()) * 12 +
      (now.getUTCMonth() - converted.getUTCMonth())
    if (months !== QUOTE_RETENTION_POLICY.accepted_model_months) {
      throw new Error(`accepted cutoff is ${months} months`)
    }
  })

  await check("the scheduled job exists and runs hourly", async () => {
    const path = join(process.cwd(), "src/jobs/expire-quote-offers.ts")
    if (!existsSync(path)) throw new Error("job file missing")
    const source = readFileSync(path, "utf8")
    if (!source.includes('schedule: "0 * * * *"')) throw new Error("schedule is not hourly")
    if (!source.includes("purgeRetainedAssetsWorkflow")) {
      throw new Error("the job does not run the retention workflow")
    }
  })

  await check("each email moment is emitted from a workflow after commit", async () => {
    const files: Record<string, string> = {
      received: "create-quote",
      analysis_ready: "accept-analysis-result",
      manual_review: "accept-analysis-result",
      quote_sent: "staff-revise-quote",
      accepted: "accept-quote",
      rejected: "reject-quote",
    }
    for (const [moment, file] of Object.entries(files)) {
      const source = readFileSync(
        join(process.cwd(), "src/workflows/quotes", `${file}.ts`),
        "utf8",
      )
      if (!source.includes("emitEventStep") || !source.includes("QUOTE_NOTIFICATION_EVENT")) {
        throw new Error(`${moment} is not emitted from ${file}`)
      }
    }
    const expiring = readFileSync(join(process.cwd(), "src/jobs/expire-quote-offers.ts"), "utf8")
    if (!expiring.includes("QUOTE_NOTIFICATION_EVENT") || !expiring.includes('moment: "expiring"')) {
      throw new Error("the job does not emit the expiring moment")
    }
  })

  await check("an expired offer transitions once and never touches an accepted one", async () => {
    const lifeOwner = `${owner}_life`
    const created = await run(createQuoteWorkflow as any, {
      ...quoteInput,
      owner_customer_id: lifeOwner,
      actor: { kind: "customer", id: lifeOwner, roles: [] },
    })
    const lifeCustomer = { kind: "customer" as const, id: lifeOwner, roles: [] as any[] }
    const system = { kind: "system" as const, id: null, roles: [] as any[] }
    const admin = { kind: "user" as const, id: "user_verify_admin", roles: ["admin"] as any[] }
    await service.transitionQuote({
      id: created.quote.id, expected_status: "draft", expected_aggregate_version: 1,
      to_status: "upload_pending", actor: lifeCustomer,
    })
    await service.transitionQuote({
      id: created.quote.id, expected_status: "upload_pending", expected_aggregate_version: 2,
      to_status: "quarantined", actor: system,
    })
    await service.transitionQuote({
      id: created.quote.id, expected_status: "quarantined", expected_aggregate_version: 3,
      to_status: "processing", actor: system,
    })
    await service.transitionQuote({
      id: created.quote.id, expected_status: "processing", expected_aggregate_version: 4,
      to_status: "review_required", actor: admin,
    })
    const priced = await run(staffReviseQuoteWorkflow as any, {
      quote_id: created.quote.id,
      actor: finance,
      snapshot: PRICE,
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      expected_aggregate_version: 5,
    })
    if (priced.quote.status !== "sent") throw new Error(`priced status ${priced.quote.status}`)

    // A second quote, already accepted, with the same past expiry.
    const accepted = await run(createQuoteWorkflow as any, {
      ...quoteInput,
      owner_customer_id: lifeOwner,
      actor: { kind: "customer", id: lifeOwner, roles: [] },
    })
    await knex("quote").where("id", accepted.quote.id).update({
      status: "accepted",
      aggregate_version: 2,
      expires_at: new Date(Date.now() - 86_400_000),
    })
    await knex("quote").where("id", created.quote.id).update({
      expires_at: new Date(Date.now() - 3_600_000),
    })

    const first = await run(expireQuoteWorkflow as any, { cutoff: new Date() })
    if (first.expired !== 1 || first.quote_ids[0] !== created.quote.id) {
      throw new Error(`expired ${first.expired}: ${JSON.stringify(first.quote_ids)}`)
    }
    const second = await run(expireQuoteWorkflow as any, { cutoff: new Date() })
    if (second.expired !== 0) throw new Error(`second sweep expired ${second.expired}`)
    const acceptedRow = await service.retrieveQuoteOrThrow(accepted.quote.id)
    if (acceptedRow.status !== "accepted") throw new Error("the accepted quote moved")
  })

  await check("retention is a no-op until approved, then erases only its targets", async () => {
    const lifeOwner = `${owner}_retention`
    const mk = async () => {
      const created = await run(createQuoteWorkflow as any, {
        ...quoteInput,
        owner_customer_id: lifeOwner,
        actor: { kind: "customer", id: lifeOwner, roles: [] },
      })
      return created.quote.id as string
    }
    const rejectedQuote = await mk()
    const oldQuote = await mk()
    const newQuote = await mk()

    const insertAsset = async (quoteId: string, state: string, updatedAt: Date) => {
      const id = `qast_${Math.random().toString(36).slice(2, 10)}`
      const key = `v1/quotes/life/${id}.stl`
      await knex("quote_asset").insert({
        id,
        quote_id: quoteId,
        public_asset_id: randomUUID(),
        role: "model",
        spec_revision: 1,
        original_filename: "fixture.stl",
        extension: "stl",
        declared_content_type: "model/stl",
        staging_key: `${key}.staging`,
        quarantine_key: key,
        claimed_byte_size: 16,
        byte_size: 16,
        state,
        intent_expires_at: new Date(Date.now() + 86_400_000),
        virus_scan_state: "clean",
        virus_scanner_version: "verify",
        virus_scan_completed_at: updatedAt,
        created_at: updatedAt,
        updated_at: updatedAt,
      })
      storage.bucket("quarantine").set(key, {
        body: Buffer.from("verify-fixture-model"),
        contentType: "model/stl",
        metadata: {},
      })
      return { id, key }
    }

    const old = new Date(Date.now() - 20 * 86_400_000)
    const rejected = await insertAsset(rejectedQuote, "rejected", old)
    const stale = await insertAsset(oldQuote, "accepted", old)
    const fresh = await insertAsset(newQuote, "accepted", new Date())

    // The accepted-model class is measured from the quote's conversion.
    await knex("quote").where("id", oldQuote).update({
      converted_at: new Date(Date.now() - 25 * 30 * 86_400_000),
    })

    const skipped = await run(purgeRetainedAssetsWorkflow as any, { approved: false })
    if (skipped.approved !== false || skipped.candidates !== 0) {
      throw new Error(`unapproved sweep did work: ${JSON.stringify(skipped)}`)
    }
    const untouched = await service.retrieveAssetOrThrow(rejected.id)
    if (untouched.state !== "rejected") throw new Error("the unapproved sweep moved a row")

    const swept = await run(purgeRetainedAssetsWorkflow as any, { approved: true })
    if (swept.candidates !== 2) throw new Error(`swept ${swept.candidates} candidates`)

    const rejectedAfter = await service.retrieveAssetOrThrow(rejected.id)
    const staleAfter = await service.retrieveAssetOrThrow(stale.id)
    const freshAfter = await service.retrieveAssetOrThrow(fresh.id)
    if (rejectedAfter.state !== "deleted") throw new Error("rejected row not deleted")
    if (staleAfter.state !== "deleted") throw new Error("stale accepted row not deleted")
    if (freshAfter.state !== "accepted") throw new Error("a recent model was erased")
    if (storage.bucket("quarantine").has(rejected.key)) throw new Error("object survived")
    if (storage.bucket("quarantine").has(stale.key)) throw new Error("object survived")
    if (!storage.bucket("quarantine").has(fresh.key)) throw new Error("recent object was erased")

    const keptQuote = await knex("quote").where("id", oldQuote).first("id", "converted_at")
    if (!keptQuote) throw new Error("the quote row was deleted")
    const events = await knex("quote_event")
      .where("quote_id", oldQuote)
      .where("event_type", "asset_retention_deleted")
    if (events.length !== 1) throw new Error(`retention events: ${events.length}`)
  })

  /* ---------------------------------------------------------------- *
   * The engine (§9.7 item 2577)
   *
   * Everything above runs with no price book, which is today's state: every
   * valid file lands in review. These checks prove the other branch — a book in
   * force, the pipeline pricing from `processing`, and a refusal routing to a
   * person with a code — because a workflow that only ever takes one branch is
   * a workflow nobody has tested.
   * ---------------------------------------------------------------- */

  const ENGINE_BOOK = {
    schema_version: 1,
    rules: [
      {
        schema_version: 1,
        pricing_version: "verify-engine-v1",
        currency_code: "ron",
        effective_from: "2020-01-01T00:00:00.000Z",
        effective_to: null,
        setup_minor: 500,
        postprocess_minor: 200,
        minimum_minor: 0,
        margin_bps: 13_000,
        max_quantity: 10,
        processes: [
          {
            process_key: "fdm",
            machine_rate_minor_per_hour: 3600,
            estimator: {
              estimator: "linear_v1",
              machine_seconds_per_cm3: 0.5,
              infill_reference_percent: 100,
              layer_height_reference_mm: 0.2,
            },
            materials: [
              {
                material_key: "pla",
                price_minor_per_kilogram: 12_000,
                density_g_per_cm3: 1.24,
              },
            ],
          },
        ],
      },
    ],
  }

  /** create → intent → upload → finalize, returning the row a parse needs. */
  const driveToProcessing = async (label: string) => {
    const created = await run(createQuoteWorkflow as any, {
      ...quoteInput,
      quantity: 2,
      owner_customer_id: owner,
      actor: customer,
      idempotency_key: `verify-engine-${label}-${Date.now()}`,
    })
    const id: string = created.quote.id
    const intent = await run(createQuoteUploadIntentWorkflow as any, {
      quote_id: id,
      actor: customer,
      display_filename: `${label}.stl`,
      request: {
        extension: "stl",
        byte_size: 134,
        declared_content_type: "model/stl",
      },
    })
    storage.simulateBrowserUpload({
      key: intent.asset.staging_key,
      body: makeStl(),
      contentType: "model/stl",
      intentToken: intent.intent.upload_token,
      claimedByteSize: 134,
    })
    const finalized = await run(finalizeQuoteUploadWorkflow as any, {
      quote_id: id,
      asset_id: intent.asset.id,
      actor: customer,
      claim: { claimed_byte_size: 134 },
    })
    const job = [...queue.jobs].reverse().find((entry) => entry.quote_id === id)
    if (!job) throw new Error("no analysis job was queued")
    return {
      id,
      assetId: intent.asset.id,
      sha256: finalized.asset.sha256,
      jobId: job.job_id,
    }
  }

  const analysisFor = (
    fixture: { assetId: string; sha256: string; jobId: string },
    overrides: Record<string, unknown>,
  ) => ({
    schema_version: 1,
    job_id: fixture.jobId,
    asset_id: fixture.assetId,
    spec_revision: 1,
    input_sha256: fixture.sha256,
    parser_version: "1.0.0",
    result: "valid",
    unit: "mm",
    bounds_mm: { x: 100, y: 100, z: 100 },
    volume_mm3: 100_000,
    vertex_count: 1200,
    triangle_count: 2400,
    component_count: 1,
    watertight: true,
    manifold: true,
    reasons: [],
    ...overrides,
  })

  await check("a valid model is priced when an approved book is in force", async () => {
    const previousBook = process.env.QUOTE_PRICING_RULES_JSON
    process.env.QUOTE_PRICING_RULES_JSON = JSON.stringify(ENGINE_BOOK)
    clearQuotePricingBookCache()
    try {
      const fixture = await driveToProcessing("engine")
      const before = await service.retrieveQuoteOrThrow(fixture.id)
      if (before.status !== "processing") throw new Error(`quote ${before.status}`)

      await run(acceptAnalysisResultWorkflow as any, {
        result: analysisFor(fixture, {}),
      })

      const priced = await service.retrieveQuoteOrThrow(fixture.id)
      if (priced.status !== "estimated") throw new Error(`status ${priced.status}`)
      // 100 cm³ × 14.88 material + 50 s × 1 machine + 200 post-processing
      // = 1,738, at a 30 % markup → 2,260 per piece; one 500 setup fee.
      if (priced.total_minor !== 5020) throw new Error(`total ${priced.total_minor}`)
      if (priced.pricing_version !== "verify-engine-v1") {
        throw new Error(`version ${priced.pricing_version}`)
      }
      const snapshot = priced.pricing_snapshot as Record<string, unknown> | null
      if (!snapshot) throw new Error("no snapshot stored")
      if (snapshot.unit_minor !== 2260) throw new Error(`unit ${snapshot.unit_minor}`)
      if (snapshot.machine_seconds !== 50) throw new Error(`seconds ${snapshot.machine_seconds}`)
      if (snapshot.volume_cm3 !== 100) throw new Error(`volume ${snapshot.volume_cm3}`)
      // The digest is over the snapshot the row carries, so a customer who
      // accepts it echoes a value that can be recomputed.
      if (priced.snapshot_sha256 !== quoteSnapshotSha256(snapshot)) {
        throw new Error("snapshot digest does not match the stored snapshot")
      }
      if (priced.aggregate_version !== before.aggregate_version + 1) {
        throw new Error("the estimate did not advance exactly one version")
      }
      if (priced.spec_revision !== before.spec_revision) {
        throw new Error("the estimate revised the model spec")
      }

      const events = await service.listEventsFor(fixture.id)
      const estimated = events.filter((event: any) => event.event_type === "quote_estimated")
      if (estimated.length !== 1) throw new Error(`estimate events: ${estimated.length}`)
      if (estimated[0].actor_type !== "system") {
        throw new Error(`estimate actor ${estimated[0].actor_type}`)
      }

      // A replayed parse must not price twice or bump the aggregate.
      await run(acceptAnalysisResultWorkflow as any, {
        result: analysisFor(fixture, {}),
      })
      const afterReplay = await service.retrieveQuoteOrThrow(fixture.id)
      if (afterReplay.aggregate_version !== priced.aggregate_version) {
        throw new Error("a replay advanced the aggregate version")
      }
      const replayedEvents = await service.listEventsFor(fixture.id)
      if (
        replayedEvents.filter((event: any) => event.event_type === "quote_estimated")
          .length !== 1
      ) {
        throw new Error("a replay priced the quote a second time")
      }

      await service.purgeQuoteDraft(fixture.id).catch(() => undefined)
    } finally {
      if (previousBook === undefined) delete process.env.QUOTE_PRICING_RULES_JSON
      else process.env.QUOTE_PRICING_RULES_JSON = previousBook
      clearQuotePricingBookCache()
    }
  })

  await check("a model outside the build envelope goes to a person", async () => {
    const previousBook = process.env.QUOTE_PRICING_RULES_JSON
    process.env.QUOTE_PRICING_RULES_JSON = JSON.stringify(ENGINE_BOOK)
    clearQuotePricingBookCache()
    try {
      const fixture = await driveToProcessing("engine-envelope")
      await run(acceptAnalysisResultWorkflow as any, {
        result: analysisFor(fixture, { bounds_mm: { x: 300, y: 300, z: 300 } }),
      })

      const routed = await service.retrieveQuoteOrThrow(fixture.id)
      if (routed.status !== "review_required") throw new Error(`status ${routed.status}`)
      if (routed.total_minor !== null) throw new Error("a price was invented")
      const events = await service.listEventsFor(fixture.id)
      const review = events.find((event: any) => event.to_status === "review_required")
      if (!review) throw new Error("no review event")
      if (review.public_message !== "BUILD_ENVELOPE_EXCEEDED") {
        throw new Error(`review reason ${review.public_message}`)
      }

      await service.purgeQuoteDraft(fixture.id).catch(() => undefined)
    } finally {
      if (previousBook === undefined) delete process.env.QUOTE_PRICING_RULES_JSON
      else process.env.QUOTE_PRICING_RULES_JSON = previousBook
      clearQuotePricingBookCache()
    }
  })

  await check("a book that moved under an accepted price refuses the conversion", async () => {
    const previousBook = process.env.QUOTE_PRICING_RULES_JSON
    process.env.QUOTE_PRICING_RULES_JSON = JSON.stringify(ENGINE_BOOK)
    clearQuotePricingBookCache()
    try {
      const fixture = await driveToProcessing("engine-drift")
      await run(acceptAnalysisResultWorkflow as any, {
        result: analysisFor(fixture, {}),
      })
      const priced = await service.retrieveQuoteOrThrow(fixture.id)
      if (priced.status !== "estimated") throw new Error(`status ${priced.status}`)

      // Staff send the engine's own snapshot; the customer accepts it.
      const sent = await run(staffReviseQuoteWorkflow as any, {
        quote_id: fixture.id,
        actor: finance,
        snapshot: priced.pricing_snapshot,
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
        expected_aggregate_version: priced.aggregate_version,
      })
      const accepted = await run(acceptQuoteWorkflow as any, {
        quote_id: fixture.id,
        actor: customer,
        request: {
          expected_aggregate_version: sent.quote.aggregate_version,
          accepted_spec_revision: sent.quote.spec_revision,
          snapshot_sha256: sent.snapshot_sha256,
        },
      })
      if (accepted.quote.status !== "accepted") {
        throw new Error(`status ${accepted.quote.status}`)
      }

      // The book is edited in place *under the same version* — the exact thing
      // D-72 forbids, and the case the digest cannot see, because the snapshot
      // is still perfectly self-consistent.
      const drifted = structuredClone(ENGINE_BOOK)
      drifted.rules[0].processes[0].materials[0].price_minor_per_kilogram = 99_000
      process.env.QUOTE_PRICING_RULES_JSON = JSON.stringify(drifted)
      clearQuotePricingBookCache()

      await refuse(
        "a book edited under the accepted version refuses the conversion",
        () =>
          run(convertQuoteToCartWorkflow as any, {
            quote_id: fixture.id,
            actor: customer,
          }),
        "PRICE_DRIFT",
      )

      // Restored, the very same acceptance converts: the refusal was about the
      // book, not about the quote, so nothing needs re-accepting.
      process.env.QUOTE_PRICING_RULES_JSON = JSON.stringify(ENGINE_BOOK)
      clearQuotePricingBookCache()
      const converted = await run(convertQuoteToCartWorkflow as any, {
        quote_id: fixture.id,
        actor: customer,
      })
      if (!converted.cart_id) throw new Error("no cart")
      const done = await service.retrieveQuoteOrThrow(fixture.id)
      if (done.status !== "converted") throw new Error(`status ${done.status}`)
    } finally {
      if (previousBook === undefined) delete process.env.QUOTE_PRICING_RULES_JSON
      else process.env.QUOTE_PRICING_RULES_JSON = previousBook
      clearQuotePricingBookCache()
    }
  })

  await check("a stored snapshot that does not reproduce its own sum is refused", async () => {
    const quoteRow = await service.retrieveQuoteOrThrow(quoteId)
    let refused = false
    try {
      await service.recordEstimate({
        quote_id: quoteId,
        snapshot: { ...PRICE, total_minor: PRICE.total_minor + 1 },
        expected_aggregate_version: quoteRow.aggregate_version,
      })
    } catch (error) {
      refused = (error as { message?: string }).message === "INVALID_PRICE_SNAPSHOT"
    }
    if (!refused) throw new Error("a tampered snapshot was accepted")
  })


  await check("quote emails dispatch through the notification module and deduplicate", async () => {
    const notificationService = container.resolve(Modules.NOTIFICATION) as unknown as {
      deleteNotifications: (ids: string[]) => Promise<unknown>
    }
    const query = container.resolve(ContainerRegistrationKeys.QUERY)
    const quoteId = "01J9VERIFYQUOTEEMAIL000001"
    const url = buildQuoteAccountUrl("https://forma.test")

    const first = await sendQuoteNotification(container, {
      to: "dev@localhost",
      moment: "quote_sent",
      quote_id: quoteId,
      account_url: url,
      revision: 2,
      channel: "feed",
    })
    try {
      if (first.status !== "success") throw new Error(`status ${first.status}`)
      if (first.template !== QUOTE_EMAIL_TEMPLATES.quote_sent) throw new Error(first.template)

      const second = await sendQuoteNotification(container, {
        to: "dev@localhost",
        moment: "quote_sent",
        quote_id: quoteId,
        account_url: url,
        revision: 2,
        channel: "feed",
      })
      if (!second.deduplicated || second.id !== first.id) {
        throw new Error("the second send was not a dedupe hit")
      }

      const { data } = await query.graph({
        entity: "notification",
        fields: ["id", "template", "data", "idempotency_key", "channel"],
        filters: { idempotency_key: first.idempotency_key },
      })
      const rows = (data ?? []) as Array<{
        id: string
        template: string
        channel: string
        data: Record<string, unknown>
      }>
      if (rows.length !== 1) throw new Error(`${rows.length} notification rows`)
      const row = rows[0]!
      if (row.channel !== "feed") throw new Error(`channel ${row.channel}`)
      const keys = Object.keys(row.data).sort().join(",")
      if (keys !== "account_url,quote_id") throw new Error(`payload carries ${keys}`)
    } finally {
      await notificationService.deleteNotifications([first.id]).catch(() => undefined)
    }
  })

  await check("the scheduled job runs all four duties without throwing", async () => {
    await expireQuoteOffers(container)
  })

  await check("fixtures removed", async () => {
    clearInjectedMediaServices()
    injectQuoteAnalysisQueue(null)
    const carts: { cart_id: string }[] = await knex("quotes_quote_cart_cart").select("cart_id")
    // Only the carts this run linked: every linked cart belongs to a purged
    // quote by construction, and the fixture prefix is the guard.
    const cartIds: string[] = []
    for (const cart of carts) {
      const ownerRow = await knex("quote")
        .join("quotes_quote_cart_cart", "quote.id", "quotes_quote_cart_cart.quote_id")
        .where("quotes_quote_cart_cart.cart_id", cart.cart_id)
        .whereLike("quote.owner_customer_id", `${OWNER_PREFIX}%`)
        .first("quote.id")
      if (ownerRow) cartIds.push(cart.cart_id)
    }
    if (cartIds.length > 0) {
      const cartService = container.resolve(Modules.CART) as any
      await cartService.deleteCarts(cartIds)
    }
    await purgeFixtures()
    await customerService.deleteCustomers([owner]).catch(() => undefined)
    const remaining = await knex("quote")
      .select("id")
      .whereLike("owner_customer_id", `${OWNER_PREFIX}%`)
    if (remaining.length > 0) throw new Error(`${remaining.length} fixture row(s) left`)
  })

  console.log(`\n${passes} passed, ${failures.length} failed`)
  if (failures.length > 0) {
    for (const failure of failures) console.error(`FAIL ${failure}`)
    throw new Error(`verify:quotes found ${failures.length} problem(s)`)
  }
  console.log("verify:quotes OK (bucket and queue are in-memory doubles)")
}
