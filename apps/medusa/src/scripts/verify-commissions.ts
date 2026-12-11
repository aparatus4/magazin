import { createHash, randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import {
  COMMISSION_TRANSITIONS,
  COMMISSION_TRANSITION_EDGES,
  COMMISSION_STATUSES,
  CommissionUploadIntentSchema,
  PRIVATE_OBJECT_KEY_PATTERN,
  MediaQueueJobSchema,
  isCommissionTransitionAllowed,
} from "@forma/contracts/commission"

import { COMMISSIONS_MODULE } from "../modules/commissions"
import {
  CANCELLATION_POLICY,
  COMMISSION_TRANSITION_GUARDS,
  VOIDABLE_CHARGE_STATUSES,
} from "../modules/commissions/service"
import {
  createCommissionCustomerLink,
  dismissCommissionCustomerLink,
  hasMatchingCustomerLink,
} from "../lib/commissions/customer-link"
import {
  COMMISSION_RETENTION,
  MARKETING_CONSENT,
  SOURCE_PHOTO_CONSENT,
} from "../config/commission-consent"
import { toCommissionDto } from "../lib/commissions/dto"
import { snapshotSha256 } from "../lib/commissions/snapshot"
import { clearInjectedMediaServices, injectMediaServices } from "../lib/media"
import { injectMediaObjectReader } from "../lib/media/download-signer"
import { resolveDeliverableAsset } from "../lib/media/asset-delivery"
import { GET as downloadAssetContent } from "../api/store/custom/commissions/assets/[public_asset_id]/content/route"
import { POST as createCommissionRoute } from "../api/store/custom/commissions/route"
import { sendCommissionError } from "../lib/commissions/http"
import { createMemoryMediaQueue, createMemoryMediaStorage } from "../lib/media/testing"
import { createUploadIntentWorkflow } from "../workflows/commissions/create-upload-intent"
import { finalizeUploadWorkflow } from "../workflows/commissions/finalize-upload"
import { deleteExpiredAssetsWorkflow } from "../workflows/commissions/delete-expired-assets"
import { deleteCommissionAssetWorkflow } from "../workflows/commissions/delete-commission-asset"
import { DELETE as deleteAssetRoute } from "../api/store/custom/commissions/[id]/assets/[asset_id]/route"
import { createCommissionWorkflow } from "../workflows/commissions/create-commission"
import { cancelCommissionWorkflow } from "../workflows/commissions/cancel-commission"
import { transitionCommissionWorkflow } from "../workflows/commissions/transition-commission"
import { config as reconcilerJobConfig } from "../jobs/reconcile-commission-payments"
import { config as paymentSubscriberConfig } from "../subscribers/commission-payment"

/* eslint-disable no-console */

const OWNER_PREFIX = "cus_verify"
const CURRENCY = "ron"
const TOTAL = 42000
const DEPOSIT = 12600
const BALANCE = 29400

/**
 * `pnpm --dir apps/medusa verify:commissions`
 *
 * Static phase: the transition table, the guard table and the status tuple must
 * agree — one guard per edge, no edge out of a terminal state.
 *
 * Runtime phase (needs the migration): walks a real commission through the whole
 * lifecycle against Postgres — brief, review, quote, price snapshot, deposit
 * charge and capture, sculpting, proof revision, approval, printing, finishing,
 * balance capture, shipment — and asserts the refusals along the way: a customer
 * cannot move staff edges, a stale aggregate version loses the CAS, an uncaptured
 * deposit cannot start sculpting, a second active charge per purpose is refused,
 * a wrong amount cannot be claimed as captured, and a replaced proof invalidates
 * an in-flight approval. Fixtures use the `cus_verify` owner prefix and are
 * deleted at the start and the end of the run.
 */
export default async function verifyCommissions({ container }: ExecArgs) {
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
  const check = async <T>(
    name: string,
    fn: () => Promise<T>
  ): Promise<T | undefined> => {
    try {
      const value = await fn()
      pass(name)
      return value
    } catch (error) {
      fail(name, (error as Error).message.split("\n")[0])
      return undefined
    }
  }
  /** Runs a mutation that must be refused; `code` is the expected reason. */
  const refuse = async (
    name: string,
    fn: () => Promise<unknown>,
    code: string
  ) => {
    try {
      await fn()
      fail(name, `expected ${code}, but the call succeeded`)
    } catch (error) {
      const message = (error as Error).message ?? ""
      if (message.includes(code)) pass(name)
      else fail(name, `expected ${code}, got "${message.split("\n")[0]}"`)
    }
  }

  /* ------------------------------------------------------------------ *
   * Static
   * ------------------------------------------------------------------ */

  const edges = [...COMMISSION_TRANSITION_EDGES].sort()
  const guarded = Object.keys(COMMISSION_TRANSITION_GUARDS).sort()

  if (edges.length !== guarded.length) {
    fail("guard coverage", `${edges.length} edges vs ${guarded.length} guards`)
  } else {
    pass(`guard coverage (${edges.length} edges)`)
  }
  for (const edge of edges) {
    if (!COMMISSION_TRANSITION_GUARDS[edge]) fail(`unguarded edge ${edge}`, "missing")
  }
  for (const edge of guarded) {
    if (!edges.includes(edge as never)) fail(`guard for illegal edge ${edge}`, "unexpected")
  }
  for (const status of COMMISSION_STATUSES) {
    if (!(status in COMMISSION_TRANSITIONS)) fail(`table entry ${status}`, "missing")
    for (const to of COMMISSION_TRANSITIONS[status]) {
      if (!isCommissionTransitionAllowed(status, to)) {
        fail(`table/validator ${status}>${to}`, "disagree")
      }
    }
  }
  for (const status of ["shipped", "cancelled"] as const) {
    if (COMMISSION_TRANSITIONS[status].length !== 0) fail(`terminal ${status}`, "has edges")
  }

  /* ------------------------------------------------------------------ *
   * §9.6 wiring: one idempotent reconciliation, two wake-up paths
   * ------------------------------------------------------------------ */

  const staticCheck = (ok: boolean, name: string, detail = "failed") => {
    if (ok) pass(name)
    else fail(name, detail)
  }

  staticCheck(
    reconcilerJobConfig.name === "reconcile-commission-payments" &&
      reconcilerJobConfig.schedule === "* * * * *",
    "reconciler runs every 60 seconds",
    `name=${reconcilerJobConfig.name} schedule=${reconcilerJobConfig.schedule}`
  )

  const subscribedEvents = ([] as string[]).concat(
    paymentSubscriberConfig.event as string | string[]
  )
  staticCheck(
    subscribedEvents.includes("payment.captured") &&
      subscribedEvents.includes("payment.refunded"),
    "payment subscriber wakes on capture and refund",
    subscribedEvents.join(",")
  )

  // A second implementation of the reconciliation is how the two paths drift;
  // both must drive the one workflow.
  const srcDir = join(process.cwd(), "src")
  const sharedWorkflow = "reconcileCommissionPaymentWorkflow"
  staticCheck(
    readFileSync(join(srcDir, "jobs/reconcile-commission-payments.ts"), "utf8").includes(
      sharedWorkflow
    ) &&
      readFileSync(join(srcDir, "subscribers/commission-payment.ts"), "utf8").includes(
        sharedWorkflow
      ),
    "job and subscriber share one reconciliation workflow"
  )

  const workflowFiles = [
    "create-commission",
    "create-upload-intent",
    "finalize-upload",
    "transition-commission",
    "set-commission-price",
    "send-deposit-checkout",
    "record-payment-captured",
    "reconcile-commission-payment",
    "resolve-charge-mismatch",
    "create-proof-revision",
    "approve-proof",
    "request-proof-changes",
    "create-balance-checkout",
    "cancel-commission",
    "delete-expired-assets",
    "delete-commission-asset",
  ]
  const missingWorkflows = workflowFiles.filter(
    (file) => !existsSync(join(srcDir, "workflows/commissions", `${file}.ts`))
  )
  staticCheck(
    missingWorkflows.length === 0,
    `all ${workflowFiles.length} commission workflow files exist`,
    missingWorkflows.join(",")
  )

  const service = container.resolve(COMMISSIONS_MODULE) as any
  const knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any

  /** Deletes every fixture row in FK order, including earlier failed runs. */
  const purgeFixtures = async () => {
    const rows: { id: string }[] = await knex("commission")
      .select("id")
      .whereLike("owner_customer_id", `${OWNER_PREFIX}%`)
    const ids = rows.map((row) => row.id)
    if (ids.length === 0) return
    const chargeIds: string[] = (
      await knex("commission_charge").select("id").whereIn("commission_id", ids)
    ).map((row: { id: string }) => row.id)
    if (chargeIds.length > 0) {
      await knex("commissions_commission_charge_payment_payment_collection")
        .whereIn("commission_charge_id", chargeIds)
        .del()
    }
    await knex("commissions_commission_cart_cart").whereIn("commission_id", ids).del()
    await knex("commissions_commission_order_order").whereIn("commission_id", ids).del()
    await knex("customer_customer_commissions_commission")
      .whereIn("commission_id", ids)
      .del()
    await knex("commission_event").whereIn("commission_id", ids).del()
    await knex("commission_asset").whereIn("commission_id", ids).del()
    await knex("commission_charge").whereIn("commission_id", ids).del()
    await knex("commission").whereIn("id", ids).del()
  }

  let schemaReady = true
  try {
    await service.listCommissions({}, { take: 1 })
  } catch (error) {
    schemaReady = false
    console.log(
      "runtime: SKIPPED — the commission tables are not migrated " +
        `(${(error as Error).message.split("\n")[0]})`
    )
  }

  if (!schemaReady) {
    console.log(`static only: ${passes} passed, ${failures.length} failed`)
    if (failures.length > 0) throw new Error(`verify:commissions found ${failures.length} problem(s)`)
    console.log("verify:commissions OK (static)")
    return
  }

  await purgeFixtures()

  const owner = `${OWNER_PREFIX}_${Date.now()}`
  const customer = { kind: "customer" as const, id: owner, roles: [] as any[] }
  const artist = { kind: "user" as const, id: "user_verify_artist", roles: ["artist"] as any[] }
  const finance = { kind: "user" as const, id: "user_verify_finance", roles: ["finance"] as any[] }
  const ops = { kind: "user" as const, id: "user_verify_ops", roles: ["ops"] as any[] }
  const system = { kind: "system" as const, id: null, roles: ["finance"] as any[] }

  await check("create starts at brief_received v1 revision 0", async () => {
    const created = await service.createCommission({
      owner_customer_id: owner,
      subject_type: "person",
      style_key: "classical",
      size_key: "24cm",
      finish_key: "sandstone",
      gift_note: "verify run",
      consent_version: "verify-v1",
      actor: customer,
    })
    if (
      created.status !== "brief_received" ||
      created.aggregate_version !== 1 ||
      created.proof_revision !== 0
    ) {
      throw new Error(
        `${created.status} v${created.aggregate_version} r${created.proof_revision}`
      )
    }
    const events = await service.listCommissionEventsFor(created.id)
    if (events.length !== 1 || events[0].event_type !== "brief_received") {
      throw new Error(`${events.length} event(s) after create`)
    }
  })

  const commission = (
    await knex("commission").select("id").where({ owner_customer_id: owner }).first()
  ) as { id: string }
  const id = commission.id

  // Production creates this in `create-commission`; this fixture used the
  // service directly, so the link is written here to mirror it.
  await createCommissionCustomerLink(container, id, owner)

  await refuse(
    "customer cannot move a staff edge",
    () =>
      service.transitionCommission({
        id,
        expected_status: "brief_received",
        expected_aggregate_version: 1,
        to_status: "review",
        actor: customer,
      }),
    "FORBIDDEN_ACTOR"
  )

  await refuse(
    "illegal edge is refused",
    () =>
      service.transitionCommission({
        id,
        expected_status: "brief_received",
        expected_aggregate_version: 1,
        to_status: "approved",
        actor: artist,
      }),
    "ILLEGAL_TRANSITION"
  )

  await check("brief_received>review bumps the version to 2", async () => {
    const result = await service.transitionCommission({
      id,
      expected_status: "brief_received",
      expected_aggregate_version: 1,
      to_status: "review",
      actor: artist,
    })
    if (result.commission.status !== "review" || result.commission.aggregate_version !== 2) {
      throw new Error(`${result.commission.status} v${result.commission.aggregate_version}`)
    }
    if (result.event.aggregate_version !== 2) throw new Error("event version not recorded")
  })

  await refuse(
    "stale aggregate version loses the CAS",
    () =>
      service.transitionCommission({
        id,
        expected_status: "brief_received",
        expected_aggregate_version: 1,
        to_status: "review",
        actor: artist,
      }),
    "STALE"
  )

  const snapshot = {
    schema_version: 1 as const,
    pricing_version: "verify-2026-12",
    currency_code: CURRENCY,
    total_minor: TOTAL,
    deposit_minor: DEPOSIT,
    balance_minor: BALANCE,
  }

  await check("price snapshot stored with its canonical digest", async () => {
    const priced = await service.setCommissionPrice({
      id,
      expected_aggregate_version: 2,
      snapshot,
      snapshot_sha256: snapshotSha256(snapshot),
      actor: finance,
    })
    if (priced.total_minor !== TOTAL || priced.aggregate_version !== 3) {
      throw new Error(`total ${priced.total_minor} v${priced.aggregate_version}`)
    }
    if (priced.snapshot_sha256 !== snapshotSha256(snapshot)) {
      throw new Error("digest not persisted")
    }
  })

  await refuse(
    "artist cannot set a price",
    () =>
      service.setCommissionPrice({
        id,
        expected_aggregate_version: 3,
        snapshot,
        snapshot_sha256: snapshotSha256(snapshot),
        actor: artist,
      }),
    "FORBIDDEN_ROLE"
  )

  await check("review>quote_sent>deposit_pending", async () => {
    await service.transitionCommission({
      id,
      expected_status: "review",
      expected_aggregate_version: 3,
      to_status: "quote_sent",
      actor: finance,
    })
    await service.transitionCommission({
      id,
      expected_status: "quote_sent",
      expected_aggregate_version: 4,
      to_status: "deposit_pending",
      actor: finance,
    })
  })

  await refuse(
    "sculpting needs a captured deposit",
    () =>
      service.transitionCommission({
        id,
        expected_status: "deposit_pending",
        expected_aggregate_version: 5,
        to_status: "sculpting",
        actor: finance,
      }),
    "NOT_CAPTURED"
  )

  const chargeSnapshot = {
    schema_version: 1 as const,
    commission_id: id,
    purpose: "deposit" as const,
    amount_minor: DEPOSIT,
    currency_code: CURRENCY,
    pricing_version: snapshot.pricing_version,
    commission_snapshot_sha256: snapshotSha256(snapshot),
    commission_aggregate_version_at_creation: 5,
  }

  const depositCharge = (await check("deposit charge created", async () =>
    service.createCommissionCharge({
      commission_id: id,
      purpose: "deposit",
      amount_minor: DEPOSIT,
      currency_code: CURRENCY,
      pricing_version: snapshot.pricing_version,
      pricing_snapshot: chargeSnapshot,
      snapshot_sha256: snapshotSha256(chargeSnapshot),
      commission_aggregate_version_at_creation: 5,
    })
  )) as any

  await refuse(
    "a second active deposit charge is refused",
    () =>
      service.createCommissionCharge({
        commission_id: id,
        purpose: "deposit",
        amount_minor: DEPOSIT,
        currency_code: CURRENCY,
        pricing_version: snapshot.pricing_version,
        pricing_snapshot: chargeSnapshot,
        snapshot_sha256: snapshotSha256(chargeSnapshot),
        commission_aggregate_version_at_creation: 5,
      }),
    "ACTIVE_CHARGE_EXISTS"
  )

  await service.attachChargePaymentCollection({
    charge_id: depositCharge.id,
    payment_collection_id: "paycol_verify_deposit",
    payment_session_id: "payses_verify_deposit",
  })

  await refuse(
    "a wrong amount cannot be claimed as captured",
    () =>
      service.claimChargeCapture({
        charge_id: depositCharge.id,
        payment_collection_id: "paycol_verify_deposit",
        payment_id: "pay_verify_deposit",
        amount_minor: DEPOSIT + 1,
        currency_code: CURRENCY,
        payment_event_key: "verify:deposit:wrong",
        actor: system,
      }),
    "AMOUNT_MISMATCH"
  )

  await check("deposit claimed as captured", async () => {
    const claimed = await service.claimChargeCapture({
      charge_id: depositCharge.id,
      payment_collection_id: "paycol_verify_deposit",
      payment_id: "pay_verify_deposit",
      amount_minor: DEPOSIT,
      currency_code: CURRENCY,
      payment_event_key: "verify:deposit:capture",
      actor: system,
    })
    if (claimed.charge.status !== "captured" || claimed.charge.amount_captured_minor !== DEPOSIT) {
      throw new Error(`${claimed.charge.status} ${claimed.charge.amount_captured_minor}`)
    }
  })

  await check("duplicate capture is a replay, not a re-application", async () => {
    const replay = await service.claimChargeCapture({
      charge_id: depositCharge.id,
      payment_collection_id: "paycol_verify_deposit",
      payment_id: "pay_verify_deposit",
      amount_minor: DEPOSIT,
      currency_code: CURRENCY,
      payment_event_key: "verify:deposit:capture",
      actor: system,
    })
    if (!replay.alreadyClaimed) throw new Error("not recognised as a replay")
  })

  const sculpting = (await check("deposit_pending>sculpting", async () =>
    service.transitionCommission({
      id,
      expected_status: "deposit_pending",
      expected_aggregate_version: 5,
      to_status: "sculpting",
      actor: system,
    })
  )) as any

  /* ------------------------------------------------------------------ *
   * Upload pipeline: real workflows, in-memory bucket and queue
   *
   * The R2 adapter and BullMQ publisher are substituted because the private
   * buckets are not provisioned in this checkout (R2_PRIVATE_ENDPOINT is still
   * a placeholder). Everything above the adapter — intent signing, intent
   * token, ownership, status policy, size/checksum enforcement, quarantine
   * copy, job payload, expiry sweep — is the production code path.
   * ------------------------------------------------------------------ */

  const memoryStorage = createMemoryMediaStorage()
  const memoryQueue = createMemoryMediaQueue()
  injectMediaServices({
    storage: memoryStorage,
    queue: memoryQueue,
    intentSecret: "verify-intent-secret-0123456789abcdef",
  })

  /** 1x1 PNG: the worker's decoder is what normally reads these bytes. */
  const PHOTO = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64"
  )
  const PHOTO_SHA = createHash("sha256").update(PHOTO).digest("hex")

  const uploadIntentFor = (
    actor: typeof customer | typeof artist,
    role: "source_photo" | "proof" | "final",
    marketingConsent = false
  ) =>
    createUploadIntentWorkflow(container).run({
      input: {
        commission_id: id,
        actor,
        request: {
          role,
          content_type: "image/png",
          display_filename: "front.png",
          claimed_byte_size: PHOTO.byteLength,
        },
        source_photo_consent:
          role === "source_photo" ? { consent_version: SOURCE_PHOTO_CONSENT.version } : null,
        marketing_consent:
          role === "source_photo" && marketingConsent
            ? { consent_version: MARKETING_CONSENT.version }
            : null,
      },
      throwOnError: false,
    })

  const runUploadIntent = async (
    actor: typeof customer | typeof artist,
    role: "source_photo" | "proof" | "final",
    marketingConsent = false
  ) => {
    const { result, errors } = await uploadIntentFor(actor, role, marketingConsent)
    if (!result) throw new Error((errors?.[0]?.error as Error)?.message ?? "intent failed")
    return result
  }

  const runFinalize = async (assetId: string, claim: { claimed_byte_size: number; client_sha256_claim?: string }, actor: typeof customer | typeof artist) => {
    const { result, errors } = await finalizeUploadWorkflow(container).run({
      input: { commission_id: id, asset_id: assetId, actor, claim },
      throwOnError: false,
    })
    if (!result) throw new Error((errors?.[0]?.error as Error)?.message ?? "finalize failed")
    return result
  }

  /**
   * intent → staged object → finalize → worker result: an `available` source
   * photo on any commission. Shared by the retention sweep and the
   * delete-on-request tests so both exercise the same production path.
   */
  const settleSourcePhoto = async (commissionId: string, marketingConsent = false) => {
    const { result, errors } = await createUploadIntentWorkflow(container).run({
      input: {
        commission_id: commissionId,
        actor: customer,
        request: {
          role: "source_photo",
          content_type: "image/png",
          display_filename: "front.png",
          claimed_byte_size: PHOTO.byteLength,
        },
        source_photo_consent: { consent_version: SOURCE_PHOTO_CONSENT.version },
        marketing_consent: marketingConsent
          ? { consent_version: MARKETING_CONSENT.version }
          : null,
      },
      throwOnError: false,
    })
    if (!result) throw new Error((errors?.[0]?.error as Error)?.message ?? "intent failed")
    const row = await knex("commission_asset")
      .select("*")
      .where({ id: result.intent.asset_id })
      .first()
    memoryStorage.simulateBrowserUpload({
      key: row.staging_key,
      body: PHOTO,
      contentType: "image/png",
      intentToken: result.intent.upload_token,
      claimedByteSize: PHOTO.byteLength,
    })
    const { result: done, errors: finalizeErrors } = await finalizeUploadWorkflow(
      container
    ).run({
      input: {
        commission_id: commissionId,
        asset_id: row.id,
        actor: customer,
        claim: { claimed_byte_size: PHOTO.byteLength, client_sha256_claim: PHOTO_SHA },
      },
      throwOnError: false,
    })
    if (!done) {
      throw new Error((finalizeErrors?.[0]?.error as Error)?.message ?? "finalize failed")
    }
    const applied = await service.applyWorkerResult({
      asset_id: row.id,
      outcome: "clean",
      byte_size: PHOTO.byteLength,
      sha256: PHOTO_SHA,
      object_key: row.quarantine_key,
      scanner_version: "verify",
    })
    if (applied.state !== "available") throw new Error(applied.state)
    return {
      assetId: row.id as string,
      publicAssetId: row.public_asset_id as string,
      stagingKey: row.staging_key as string,
      quarantineKey: row.quarantine_key as string,
    }
  }

  const sourceAsset = (await check(
    "customer source-photo intent is signed with server-generated keys",
    async () => {
      const intent = await runUploadIntent(customer, "source_photo")
      const parsed = CommissionUploadIntentSchema.safeParse(intent.intent)
      if (!parsed.success) throw new Error("intent does not satisfy the public contract")
      if (!intent.intent.upload_url.startsWith("https://")) throw new Error("not https")
      if (intent.intent.max_bytes !== PHOTO.byteLength) throw new Error("max_bytes mismatch")
      if (intent.intent.upload_token.length !== 43) throw new Error("token width")

      const row = await knex("commission_asset").select("*").where({ id: intent.intent.asset_id }).first()
      if (row.state !== "intent") throw new Error(row.state)
      if (!PRIVATE_OBJECT_KEY_PATTERN.test(row.staging_key)) throw new Error("staging key shape")
      if (!PRIVATE_OBJECT_KEY_PATTERN.test(row.quarantine_key)) throw new Error("quarantine key shape")
      if (row.staging_key.split("/")[2] !== id) throw new Error("owner segment is not the commission")
      if (row.staging_key === row.quarantine_key) throw new Error("staging and quarantine share a key")
      return {
        assetId: row.id as string,
        stagingKey: row.staging_key as string,
        quarantineKey: row.quarantine_key as string,
        token: intent.intent.upload_token,
      }
    }
  )) as any

  await refuse(
    "a stranger cannot mint an intent for someone else's commission",
    async () => {
      const { result, errors } = await createUploadIntentWorkflow(container).run({
        input: {
          commission_id: id,
          actor: { ...customer, id: `${OWNER_PREFIX}_intruder` },
          request: {
            role: "source_photo",
            content_type: "image/png",
            display_filename: "front.png",
            claimed_byte_size: PHOTO.byteLength,
          },
          source_photo_consent: { consent_version: "consent-v1" },
        },
        throwOnError: false,
      })
      if (!result) throw new Error((errors?.[0]?.error as Error)?.message ?? "intent failed")
      throw new Error("stranger was allowed")
    },
    "COMMISSION_NOT_FOUND"
  )

  await refuse(
    "a customer cannot mint a proof intent",
    () => runUploadIntent(customer, "proof"),
    "FORBIDDEN_ROLE"
  )

  await refuse(
    "finalize before the object exists is refused",
    () => runFinalize(sourceAsset.assetId, { claimed_byte_size: PHOTO.byteLength }, customer),
    "OBJECT_MISSING"
  )

  await refuse(
    "finalize with a size the object does not have is refused",
    async () => {
      memoryStorage.simulateBrowserUpload({
        key: sourceAsset.stagingKey,
        body: PHOTO,
        contentType: "image/png",
        intentToken: sourceAsset.token,
        claimedByteSize: PHOTO.byteLength,
      })
      return await runFinalize(
        sourceAsset.assetId,
        { claimed_byte_size: PHOTO.byteLength + 1 },
        customer
      )
    },
    "BYTE_SIZE_MISMATCH"
  )

  await refuse(
    "a client checksum that disagrees with the stored bytes is refused",
    () => runFinalize(
      sourceAsset.assetId,
      { claimed_byte_size: PHOTO.byteLength, client_sha256_claim: "c".repeat(64) },
      customer
    ),
    "CHECKSUM_MISMATCH"
  )

  await check("finalize quarantines the bytes and enqueues exactly one job", async () => {
    const result = await runFinalize(
      sourceAsset.assetId,
      { claimed_byte_size: PHOTO.byteLength, client_sha256_claim: PHOTO_SHA },
      customer
    )
    if (result.already_finalized) throw new Error("reported as a replay")
    if (result.asset.state !== "processing") throw new Error(result.asset.state)
    if (!memoryStorage.bucket("quarantine").has(sourceAsset.quarantineKey)) {
      throw new Error("quarantine copy missing")
    }
    if (memoryQueue.jobs.length !== 1) throw new Error(`${memoryQueue.jobs.length} job(s)`)
    const job = memoryQueue.jobs[0]
    const parsed = MediaQueueJobSchema.safeParse(job)
    if (!parsed.success) throw new Error("job does not satisfy the queue contract")
    if (job.object_key !== sourceAsset.quarantineKey) throw new Error("job points at staging")
    if (job.sha256 !== PHOTO_SHA) throw new Error("job digest is not the server-measured one")
    if (job.kind !== "source_photo" || job.owner_id !== id) throw new Error("job identity")
    const row = await knex("commission_asset").select("*").where({ id: sourceAsset.assetId }).first()
    if (row.sha256 !== PHOTO_SHA) throw new Error("server digest not persisted")
    if (row.client_sha256_claim !== PHOTO_SHA) throw new Error("client claim not kept beside it")
    if (memoryStorage.bucket("staging").has(sourceAsset.stagingKey)) throw new Error("staging copy kept")
  })

  await check("a replayed finalize is a replay, not a second job", async () => {
    const result = await runFinalize(
      sourceAsset.assetId,
      { claimed_byte_size: PHOTO.byteLength, client_sha256_claim: PHOTO_SHA },
      customer
    )
    if (!result.already_finalized) throw new Error("not recognised as a replay")
    if (memoryQueue.jobs.length !== 1) throw new Error(`${memoryQueue.jobs.length} job(s)`)
  })

  await refuse(
    "a replay whose checksum contradicts the stored bytes is refused",
    () =>
      runFinalize(
        sourceAsset.assetId,
        { claimed_byte_size: PHOTO.byteLength, client_sha256_claim: "b".repeat(64) },
        customer
      ),
    "CHECKSUM_MISMATCH"
  )

  await refuse(
    "a missing commission answers the same code as a foreign one",
    () => service.retrieveCommissionOrThrow("com_verify_absent"),
    "COMMISSION_NOT_FOUND"
  )

  await refuse(
    "an object that did not come through the intent cannot be finalized",
    async () => {
      const intent = await runUploadIntent(customer, "source_photo")
      const row = await knex("commission_asset").select("*").where({ id: intent.intent.asset_id }).first()
      // Same bytes, wrong metadata: a PUT that bypassed the signed intent.
      memoryStorage.simulateBrowserUpload({
        key: row.staging_key,
        body: PHOTO,
        contentType: "image/png",
        intentToken: "A".repeat(43),
        claimedByteSize: PHOTO.byteLength,
      })
      return await runFinalize(
        intent.intent.asset_id,
        { claimed_byte_size: PHOTO.byteLength },
        customer
      )
    },
    "INTENT_TOKEN_MISMATCH"
  )

  await check("the expiry sweep tombstones a stale intent and removes both objects", async () => {
    const intent = await runUploadIntent(customer, "source_photo")
    const row = await knex("commission_asset").select("*").where({ id: intent.intent.asset_id }).first()
    memoryStorage.simulateBrowserUpload({
      key: row.staging_key,
      body: PHOTO,
      contentType: "image/png",
      intentToken: intent.intent.upload_token,
      claimedByteSize: PHOTO.byteLength,
    })
    await knex("commission_asset")
      .where({ id: row.id })
      .update({ intent_expires_at: new Date(Date.now() - 60_000) })

    const { result, errors } = await deleteExpiredAssetsWorkflow(container).run({
      input: { cutoff: new Date() },
      throwOnError: false,
    })
    if (!result) throw new Error((errors?.[0]?.error as Error)?.message ?? "sweep failed")
    if (result.expired_assets < 1) throw new Error("nothing expired")
    if (memoryStorage.bucket("staging").has(row.staging_key)) throw new Error("staging object kept")
    if (memoryStorage.bucket("quarantine").has(row.quarantine_key)) {
      throw new Error("quarantine object kept")
    }
    const after = await knex("commission_asset").select("state").where({ id: row.id }).first()
    if (after.state !== "expired") throw new Error(after.state)

    await refuse(
      "an expired intent can no longer be finalized",
      () => runFinalize(row.id, { claimed_byte_size: PHOTO.byteLength }, customer),
      "ASSET_EXPIRED"
    )
  })

  await refuse(
    "an unknown consent version is refused at upload-intent",
    async () => {
      const { result, errors } = await createUploadIntentWorkflow(container).run({
        input: {
          commission_id: id,
          actor: customer,
          request: {
            role: "source_photo",
            content_type: "image/png",
            display_filename: "front.png",
            claimed_byte_size: PHOTO.byteLength,
          },
          source_photo_consent: { consent_version: "likeness-1999-01" },
        },
        throwOnError: false,
      })
      if (!result) throw new Error((errors?.[0]?.error as Error)?.message ?? "intent failed")
      throw new Error("an unsupported consent version was accepted")
    },
    "CONSENT_VERSION_UNSUPPORTED"
  )

  await refuse(
    "an unknown promotional-consent version is refused too",
    async () => {
      const { result, errors } = await createUploadIntentWorkflow(container).run({
        input: {
          commission_id: id,
          actor: customer,
          request: {
            role: "source_photo",
            content_type: "image/png",
            display_filename: "front.png",
            claimed_byte_size: PHOTO.byteLength,
          },
          source_photo_consent: { consent_version: SOURCE_PHOTO_CONSENT.version },
          marketing_consent: { consent_version: "promotion-1999-01" },
        },
        throwOnError: false,
      })
      if (!result) throw new Error((errors?.[0]?.error as Error)?.message ?? "intent failed")
      throw new Error("an unsupported promotional-consent version was accepted")
    },
    "MARKETING_CONSENT_VERSION_UNSUPPORTED"
  )

  await check(
    "promotional consent is recorded separately from the likeness consent",
    async () => {
      // Its own commission: an asset carrying promotional consent on the main
      // fixture would legitimately suppress that commission's retention clock,
      // and the shipment assertion below reads it.
      const consented = await service.createCommission({
        owner_customer_id: owner,
        subject_type: "person",
        style_key: "classical",
        size_key: "24cm",
        finish_key: "sandstone",
        consent_version: SOURCE_PHOTO_CONSENT.version,
        actor: customer,
      })
      await createCommissionCustomerLink(container, consented.id, owner)
      const { result, errors } = await createUploadIntentWorkflow(container).run({
        input: {
          commission_id: consented.id,
          actor: customer,
          request: {
            role: "source_photo",
            content_type: "image/png",
            display_filename: "front.png",
            claimed_byte_size: PHOTO.byteLength,
          },
          source_photo_consent: { consent_version: SOURCE_PHOTO_CONSENT.version },
          marketing_consent: { consent_version: MARKETING_CONSENT.version },
        },
        throwOnError: false,
      })
      if (!result) throw new Error((errors?.[0]?.error as Error)?.message ?? "intent failed")
      const row = await knex("commission_asset")
        .select("consent_version", "consent_at", "marketing_consent_version", "marketing_consent_at")
        .where({ id: result.intent.asset_id })
        .first()
      if (row.consent_version !== SOURCE_PHOTO_CONSENT.version) {
        throw new Error(`likeness consent is ${row.consent_version}`)
      }
      if (row.marketing_consent_version !== MARKETING_CONSENT.version) {
        throw new Error(`promotional consent is ${row.marketing_consent_version}`)
      }
      if (!row.consent_at || !row.marketing_consent_at) {
        throw new Error("a consent timestamp is missing")
      }
    }
  )

  const proofAssetId = (await check(
    "artist proof upload: intent → finalize → worker result → available",
    async () => {
      const intent = await runUploadIntent(artist, "proof")
      const row = await knex("commission_asset").select("*").where({ id: intent.intent.asset_id }).first()
      memoryStorage.simulateBrowserUpload({
        key: row.staging_key,
        body: PHOTO,
        contentType: "image/png",
        intentToken: intent.intent.upload_token,
        claimedByteSize: PHOTO.byteLength,
      })
      await runFinalize(
        intent.intent.asset_id,
        { claimed_byte_size: PHOTO.byteLength, client_sha256_claim: PHOTO_SHA },
        artist
      )
      const applied = await service.applyWorkerResult({
        asset_id: intent.intent.asset_id,
        outcome: "clean",
        byte_size: PHOTO.byteLength,
        sha256: PHOTO_SHA,
        object_key: row.quarantine_key,
        scanner_version: "verify",
      })
      if (applied.state !== "available") throw new Error(applied.state)
      return applied.id as string
    }
  )) as string

  const proof = (await check("proof revision 1 sent", async () =>
    service.createProofRevision({
      id,
      expected_status: "sculpting",
      expected_aggregate_version: sculpting.commission.aggregate_version,
      asset_id: proofAssetId,
      actor: artist,
    })
  )) as any

  await refuse(
    "approval for a stale revision is refused",
    () =>
      service.transitionCommission({
        id,
        expected_status: "proof_sent",
        expected_aggregate_version: proof.commission.aggregate_version,
        to_status: "approved",
        actor: customer,
        proof_revision: 0,
      }),
    "STALE_PROOF"
  )

  // Ownership is checked before the optimistic tokens, so a stranger cannot use
  // STALE_STATE/STALE_PROOF as an oracle for a commission that is not theirs:
  // a wrong version still answers the uniform 404.
  const stranger = { kind: "customer" as const, id: "cus_verify_stranger", roles: [] as any[] }

  await refuse(
    "a stranger cannot approve another customer's proof",
    () =>
      service.transitionCommission({
        id,
        expected_status: "proof_sent",
        expected_aggregate_version: proof.commission.aggregate_version,
        to_status: "approved",
        actor: stranger,
        proof_revision: 1,
      }),
    "COMMISSION_NOT_FOUND"
  )

  await refuse(
    "a stranger's stale version still answers 404, not STALE_STATE",
    () =>
      service.transitionCommission({
        id,
        expected_status: "proof_sent",
        expected_aggregate_version: proof.commission.aggregate_version + 99,
        to_status: "approved",
        actor: stranger,
        proof_revision: 1,
      }),
    "COMMISSION_NOT_FOUND"
  )

  await refuse(
    "a stranger cannot request changes on another customer's proof",
    () =>
      service.transitionCommission({
        id,
        expected_status: "proof_sent",
        expected_aggregate_version: proof.commission.aggregate_version,
        to_status: "changes_requested",
        actor: stranger,
        reason: "not mine",
        proof_revision: 1,
      }),
    "COMMISSION_NOT_FOUND"
  )

  const approved = (await check("customer approves revision 1", async () =>
    service.transitionCommission({
      id,
      expected_status: "proof_sent",
      expected_aggregate_version: proof.commission.aggregate_version,
      to_status: "approved",
      actor: customer,
      proof_revision: 1,
    })
  )) as any

  const finishing = (await check("approved>printing>finishing", async () => {
    await service.transitionCommission({
      id,
      expected_status: "approved",
      expected_aggregate_version: approved.commission.aggregate_version,
      to_status: "printing",
      actor: artist,
    })
    return await service.transitionCommission({
      id,
      expected_status: "printing",
      expected_aggregate_version: approved.commission.aggregate_version + 1,
      to_status: "finishing",
      actor: artist,
    })
  })) as any

  await check("finishing>balance_pending", async () => {
    await service.transitionCommission({
      id,
      expected_status: "finishing",
      expected_aggregate_version: finishing.commission.aggregate_version,
      to_status: "balance_pending",
      actor: finance,
    })
  })

  const balanceSnapshot = {
    ...chargeSnapshot,
    purpose: "balance" as const,
    amount_minor: BALANCE,
  }
  const balanceCharge = (await check("balance charge created", async () =>
    service.createCommissionCharge({
      commission_id: id,
      purpose: "balance",
      amount_minor: BALANCE,
      currency_code: CURRENCY,
      pricing_version: snapshot.pricing_version,
      pricing_snapshot: balanceSnapshot,
      snapshot_sha256: snapshotSha256(balanceSnapshot),
      commission_aggregate_version_at_creation: finishing.commission.aggregate_version + 1,
    })
  )) as any

  await service.attachChargePaymentCollection({
    charge_id: balanceCharge.id,
    payment_collection_id: "paycol_verify_balance",
  })

  await refuse(
    "shipment is refused while the balance is unpaid",
    () =>
      service.transitionCommission({
        id,
        expected_status: "balance_pending",
        expected_aggregate_version: finishing.commission.aggregate_version + 1,
        to_status: "shipped",
        actor: ops,
      }),
    "PAYMENT_NOT_SETTLED"
  )

  await service.claimChargeCapture({
    charge_id: balanceCharge.id,
    payment_collection_id: "paycol_verify_balance",
    payment_id: "pay_verify_balance",
    amount_minor: BALANCE,
    currency_code: CURRENCY,
    payment_event_key: "verify:balance:capture",
    actor: system,
  })

  await check("balance_pending>shipped once both charges are settled", async () => {
    const shipped = await service.transitionCommission({
      id,
      expected_status: "balance_pending",
      expected_aggregate_version: finishing.commission.aggregate_version + 1,
      to_status: "shipped",
      actor: ops,
    })
    if (shipped.commission.status !== "shipped") throw new Error(shipped.commission.status)
  })

  await refuse(
    "no uploads are accepted once the commission is shipped",
    () => runUploadIntent(customer, "source_photo"),
    "UPLOAD_NOT_ALLOWED_IN_SHIPPED"
  )

  await check("event trail is append-only with non-decreasing versions", async () => {
    const trail = await service.listCommissionEventsFor(id)
    const versions = trail.map((event: { aggregate_version: number }) => event.aggregate_version)
    for (let index = 1; index < versions.length; index += 1) {
      // Payment events record the current version without bumping it, so the
      // trail is non-decreasing; a status event must however always advance.
      if (versions[index] < versions[index - 1]) {
        const detail = trail
          .map(
            (event: any) =>
              `${event.commission_id}/${event.event_type}/${event.aggregate_version}@${new Date(
                event.created_at
              ).toISOString()}`
          )
          .join(" ")
        throw new Error(`versions ${versions.join(",")} :: ${detail}`)
      }
    }
    const statusVersions = trail
      .filter((event: { event_type: string }) => event.event_type.startsWith("status:"))
      .map((event: { aggregate_version: number }) => event.aggregate_version)
    for (let index = 1; index < statusVersions.length; index += 1) {
      if (statusVersions[index] <= statusVersions[index - 1]) {
        throw new Error(`status versions ${statusVersions.join(",")}`)
      }
    }
    if (trail.length < 12) throw new Error(`only ${trail.length} events`)
  })

  // The storefront projection: the route layer's safe DTO is exercised against
  // real rows here (assets, the full event trail, both charges), and the private
  // half of CommissionAsset must not survive the mapping.
  await check("the customer DTO projects real rows and leaks no private field", async () => {
    const row = await service.retrieveCommissionOrThrow(id)
    const [assets, events, charges] = await Promise.all([
      service.listAssets(id),
      service.listCommissionEventsFor(id),
      service.listChargesFor(id),
    ])
    const dto = toCommissionDto(row, assets, events, charges)
    const json = JSON.stringify(dto)
    for (const forbidden of [
      "object_key",
      "staging_key",
      "quarantine_key",
      "sha256",
      "provider_payment_id",
      "payment_collection_id",
      "payment_session_id",
      "client_sha256_claim",
      "public_derivative_key",
    ]) {
      if (json.includes(forbidden)) throw new Error(`the DTO leaked ${forbidden}`)
    }
    if (dto.status !== "shipped") throw new Error(`expected shipped, got ${dto.status}`)
    if (dto.assets.length === 0) throw new Error("expected the uploaded assets")
    if (dto.charges.length < 2) throw new Error(`expected deposit and balance, got ${dto.charges.length}`)
    if (dto.events.length < 12) throw new Error(`expected the event trail, got ${dto.events.length}`)
    if (!dto.events.some((event) => event.event_type.startsWith("status:"))) {
      throw new Error("expected status events")
    }
    if (dto.pricing === null || dto.pricing.total_minor !== TOTAL) {
      throw new Error("expected the price snapshot")
    }
  })

  /* ------------------------------------------------------------------ *
   * §9.6 consent/deletion operations (D-35)
   * ------------------------------------------------------------------ */

  await check(
    "a terminal transition starts the 30-day retention clock",
    async () => {
      const row = await knex("commission").select("retention_deadline").where({ id }).first()
      if (!row?.retention_deadline) throw new Error("no deadline was stamped on shipment")
      const deadline = new Date(row.retention_deadline).getTime()
      const expected =
        Date.now() + COMMISSION_RETENTION.without_promotion_days * 24 * 60 * 60 * 1000
      if (Math.abs(deadline - expected) > 60_000) {
        throw new Error(
          `deadline is ${Math.round((deadline - Date.now()) / 3_600_000)}h away, expected 30 days`
        )
      }
    }
  )

  await check(
    "retention deletes a terminal commission's photographs after the window and keeps the ones the customer allowed to be shown",
    async () => {
      // A second commission, because the main fixture is already shipped and
      // its assets are the ones the DTO assertions above read. Same owner: the
      // upload workflow answers COMMISSION_NOT_FOUND for a commission the
      // authenticated actor does not own.
      const commission = await service.createCommission({
        owner_customer_id: owner,
        subject_type: "person",
        style_key: "classical",
        size_key: "24cm",
        finish_key: "sandstone",
        consent_version: SOURCE_PHOTO_CONSENT.version,
        actor: customer,
      })
      await createCommissionCustomerLink(container, commission.id, owner)

      const settle = (marketingConsent: boolean) =>
        settleSourcePhoto(commission.id, marketingConsent)

      const kept = await settle(true)
      const doomed = await settle(false)

      // Uploads are refused once a commission ships, so the terminal state and
      // the expired clock are fixture-written last: the transition itself would
      // stamp `now + 30 days`, and this row is the 31st day.
      await knex("commission")
        .where({ id: commission.id })
        .update({ status: "shipped", retention_deadline: new Date(Date.now() - 60_000) })

      const chargesBefore = (
        await knex("commission_charge").where({ commission_id: commission.id }).count()
      )[0].count as string

      const { result, errors } = await deleteExpiredAssetsWorkflow(container).run({
        input: { cutoff: new Date() },
        throwOnError: false,
      })
      if (!result) throw new Error((errors?.[0]?.error as Error)?.message ?? "sweep failed")
      if (result.retention_assets < 1) throw new Error("nothing was retired")
      if (result.kept_by_promotion_consent < 1) {
        throw new Error("promotional consent did not protect its asset")
      }

      const afterDoomed = await knex("commission_asset")
        .select("*")
        .where({ id: doomed.assetId })
        .first()
      if (afterDoomed.state !== "deleted") throw new Error(`doomed asset is ${afterDoomed.state}`)
      if (afterDoomed.object_key !== null) throw new Error("a deleted asset kept its object key")
      if (afterDoomed.staging_key !== null || afterDoomed.quarantine_key !== null) {
        throw new Error("a deleted asset kept a private key")
      }
      if (memoryStorage.bucket("quarantine").has(doomed.quarantineKey)) {
        throw new Error("the quarantined object is still in the bucket")
      }

      const afterKept = await knex("commission_asset")
        .select("state")
        .where({ id: kept.assetId })
        .first()
      if (afterKept.state === "deleted") throw new Error("the consented asset was deleted")

      const events = await knex("commission_event")
        .select("event_type")
        .where({ commission_id: commission.id })
      if (!events.some((event: { event_type: string }) => event.event_type === "asset_retention_deleted")) {
        throw new Error("no deletion audit event")
      }

      // Accounting records outlive the photographs: the commission and its
      // charges are still there, only the bytes are gone.
      const accounting = await knex("commission").select("id").where({ id: commission.id }).first()
      if (!accounting) throw new Error("the commission row was removed")
      const chargesAfter = (
        await knex("commission_charge").where({ commission_id: commission.id }).count()
      )[0].count as string
      if (chargesAfter !== chargesBefore) throw new Error("a charge row was removed")

      // Idempotent: the next tick finds nothing left to retire.
      const second = await deleteExpiredAssetsWorkflow(container).run({
        input: { cutoff: new Date() },
        throwOnError: false,
      })
      if (!second.result) throw new Error("the second sweep failed")
      if (second.result.retention_assets !== 0) {
        throw new Error(`the second sweep retired ${second.result.retention_assets} again`)
      }
      if (second.result.kept_by_promotion_consent < 1) {
        throw new Error("the consented asset stopped being counted")
      }
    }
  )

  /* ------------------------------------------------------------------ *
   * §9.6 item 2357: the customer's delete-on-request path
   *
   * Objects first, tombstone second — the same recoverable ordering the
   * retention sweep uses — and every refusal is one coded ASSET_NOT_FOUND.
   * ------------------------------------------------------------------ */

  const deleteFixture = (await check(
    "a customer's deletion request removes the objects and tombstones the row",
    async () => {
      const commission = await service.createCommission({
        owner_customer_id: owner,
        subject_type: "person",
        style_key: "classical",
        size_key: "24cm",
        finish_key: "sandstone",
        consent_version: SOURCE_PHOTO_CONSENT.version,
        actor: customer,
      })
      await createCommissionCustomerLink(container, commission.id, owner)

      // One asset carries the promotional permission: an explicit request must
      // outrank it, or "delete on request" would be a lie for anyone who ever
      // ticked the marketing box.
      const consented = await settleSourcePhoto(commission.id, true)
      const plain = await settleSourcePhoto(commission.id, false)

      // A versioned bucket keeps earlier copies behind a delete marker, so the
      // fixture has three versions of the photograph and the request must take
      // all of them (§8.7.3 K: erasure, not a soft delete).
      memoryStorage.simulateVersion("quarantine", consented.quarantineKey)
      memoryStorage.simulateVersion("quarantine", consented.quarantineKey)
      if (memoryStorage.versionCount("quarantine", consented.quarantineKey) !== 3) {
        throw new Error("the fixture did not build three versions")
      }

      const { result, errors } = await deleteCommissionAssetWorkflow(container).run({
        input: { commission_id: commission.id, asset_id: consented.assetId, actor: customer },
        throwOnError: false,
      })
      if (!result) throw new Error((errors?.[0]?.error as Error)?.message ?? "delete failed")
      if (result.already_deleted) throw new Error("reported as a replay")
      if (result.objects_removed < 1) throw new Error("no object was removed")

      const row = await knex("commission_asset").select("*").where({ id: consented.assetId }).first()
      if (row.state !== "deleted") throw new Error(row.state)
      if (row.staging_key !== null || row.quarantine_key !== null || row.object_key !== null) {
        throw new Error("a deleted row kept a private key")
      }
      if (row.marketing_consent_at !== null || row.marketing_consent_version !== null) {
        throw new Error("promotional consent survived the deletion request")
      }
      if (memoryStorage.bucket("quarantine").has(consented.quarantineKey)) {
        throw new Error("the quarantined object is still in the bucket")
      }
      // Every version, not just the live one: a delete marker would leave the
      // photograph recoverable by version id.
      if (memoryStorage.versionCount("quarantine", consented.quarantineKey) !== 0) {
        throw new Error("a version of the photograph survived the request")
      }

      const events = await knex("commission_event")
        .select("event_type", "actor_type")
        .where({ commission_id: commission.id, event_type: "asset_deleted_on_request" })
      if (events.length !== 1) throw new Error(`${events.length} request event(s)`)
      if (events[0].actor_type !== "customer") throw new Error(events[0].actor_type)

      // Accounting records outlive the photograph.
      const stillThere = await knex("commission").select("id").where({ id: commission.id }).first()
      if (!stillThere) throw new Error("the commission row was removed")

      return { commission, plain }
    }
  )) as any

  await check(
    "delete-on-request refuses a stranger, a dangling link and another commission's asset",
    async () => {
      const { commission, plain } = deleteFixture
      const refusal = async (input: {
        commissionId: string
        assetId: string
        actor: any
      }) => {
        const { result, errors } = await deleteCommissionAssetWorkflow(container).run({
          input: { commission_id: input.commissionId, asset_id: input.assetId, actor: input.actor },
          throwOnError: false,
        })
        if (result) throw new Error("a refused request succeeded")
        const message = (errors?.[0]?.error as Error)?.message ?? ""
        if (!message.includes("ASSET_NOT_FOUND")) {
          throw new Error(`expected ASSET_NOT_FOUND, got "${message}"`)
        }
      }

      await refusal({
        commissionId: commission.id,
        assetId: plain.assetId,
        actor: { ...customer, id: `${OWNER_PREFIX}_intruder` },
      })

      await dismissCommissionCustomerLink(container, commission.id, owner)
      try {
        await refusal({ commissionId: commission.id, assetId: plain.assetId, actor: customer })
      } finally {
        await createCommissionCustomerLink(container, commission.id, owner)
      }

      // Addressed through another (owned) commission: the asset's own
      // commission_id must match the one in the path, or the id is an oracle.
      await refusal({ commissionId: id, assetId: plain.assetId, actor: customer })

      const after = await knex("commission_asset").select("state").where({ id: plain.assetId }).first()
      if (after.state !== "available") throw new Error(`the refusals damaged the asset (${after.state})`)
      if (!memoryStorage.bucket("quarantine").has(plain.quarantineKey)) {
        throw new Error("a refused request removed the object")
      }
    }
  )

  await check("a repeated deletion request is a no-op with no second audit event", async () => {
    const { commission, plain } = deleteFixture

    const first = await deleteCommissionAssetWorkflow(container).run({
      input: { commission_id: commission.id, asset_id: plain.assetId, actor: customer },
      throwOnError: false,
    })
    if (!first.result || first.result.already_deleted) {
      throw new Error((first.errors?.[0]?.error as Error)?.message ?? "the first delete failed")
    }

    const second = await deleteCommissionAssetWorkflow(container).run({
      input: { commission_id: commission.id, asset_id: plain.assetId, actor: customer },
      throwOnError: false,
    })
    if (!second.result) throw new Error("the replay failed")
    if (!second.result.already_deleted) throw new Error("not recognised as a replay")
    if (second.result.objects_removed !== 0) throw new Error("the replay removed objects")

    const events = await knex("commission_event")
      .select("id")
      .where({ commission_id: commission.id, event_type: "asset_deleted_on_request" })
    if (events.length !== 2) throw new Error(`${events.length} audit event(s) for two assets`)
  })

  const ownerAuthForDelete = { actor_id: owner, actor_type: "customer" }

  /* The route's own `req`/`res` contract, without an HTTP server. */
  const deleteWith = async (input: {
    commissionId: string
    assetId: string
    auth?: { actor_id: string; actor_type: string } | null
  }) => {
    const out = {
      // Express answers 200 when the handler writes a body without a status.
      status: 200,
      headers: {} as Record<string, string>,
      json: null as any,
      body: Buffer.alloc(0),
    }
    const res: any = {
      status(code: number) {
        out.status = code
        return res
      },
      setHeader(name: string, value: string) {
        out.headers[name.toLowerCase()] = String(value)
        return res
      },
      json(payload: unknown) {
        out.json = payload
        out.body = Buffer.from(JSON.stringify(payload))
        out.headers["content-type"] = "application/json"
        return res
      },
      send(payload: unknown) {
        out.body = Buffer.from(payload as Uint8Array)
        return res
      },
    }
    const req: any = {
      params: { id: input.commissionId, asset_id: input.assetId },
      auth_context: input.auth ?? undefined,
      scope: container,
      body: {},
    }
    await deleteAssetRoute(req, res)
    return out
  }

  await check("the delete route answers the full DTO and is idempotent over HTTP", async () => {
    const { commission } = deleteFixture
    const extra = await settleSourcePhoto(commission.id)

    const response = await deleteWith({
      commissionId: commission.id,
      assetId: extra.assetId,
      auth: ownerAuthForDelete,
    })
    if (response.status !== 200) throw new Error(JSON.stringify(response.json))
    if (response.json.deleted_asset_id !== extra.assetId) throw new Error("wrong asset id")
    if (response.json.already_deleted !== false) throw new Error("reported as a replay")
    const projected = (response.json.commission.assets as any[]).find(
      (asset) => asset.id === extra.assetId
    )
    if (projected?.state !== "deleted") throw new Error(`DTO state ${projected?.state}`)

    const replay = await deleteWith({
      commissionId: commission.id,
      assetId: extra.assetId,
      auth: ownerAuthForDelete,
    })
    if (replay.status !== 200 || replay.json.already_deleted !== true) {
      throw new Error(`${replay.status} ${replay.json?.already_deleted}`)
    }
  })

  await check("the delete route answers one coded 404 and 401 unauthenticated", async () => {
    const { commission, plain } = deleteFixture

    const anonymous = await deleteWith({
      commissionId: commission.id,
      assetId: "cmasset_verify_unknown",
    })
    if (anonymous.status !== 401) throw new Error(String(anonymous.status))
    if (JSON.parse(anonymous.body.toString("utf8")).code !== "AUTHENTICATION_REQUIRED") {
      throw new Error(anonymous.body.toString("utf8"))
    }

    const foreign = await deleteWith({
      commissionId: commission.id,
      assetId: "cmasset_verify_unknown",
      auth: { actor_id: `${OWNER_PREFIX}_other`, actor_type: "customer" },
    })
    const unknown = await deleteWith({
      commissionId: commission.id,
      assetId: "cmasset_verify_unknown",
      auth: ownerAuthForDelete,
    })
    const malformed = await deleteWith({
      commissionId: commission.id,
      assetId: "not an id",
      auth: ownerAuthForDelete,
    })
    const wrongCommission = await deleteWith({
      commissionId: id,
      assetId: plain.assetId,
      auth: ownerAuthForDelete,
    })
    for (const [label, response] of [
      ["foreign", foreign],
      ["unknown", unknown],
      ["malformed", malformed],
      ["wrong commission", wrongCommission],
    ] as const) {
      if (response.status !== 404) throw new Error(`${label}: ${response.status}`)
    }
    if (
      !foreign.body.equals(unknown.body) ||
      !unknown.body.equals(malformed.body) ||
      !malformed.body.equals(wrongCommission.body)
    ) {
      throw new Error("the refusals are distinguishable")
    }
    const code = JSON.parse(foreign.body.toString("utf8")).code
    if (code !== "ASSET_NOT_FOUND") throw new Error(code)
  })

  /* ------------------------------------------------------------------ *
   * D-5 cancellation/refund policy + §8.7.3 G2 customer link
   * ------------------------------------------------------------------ */

  staticCheck(
    CANCELLATION_POLICY.approved === true &&
      CANCELLATION_POLICY.roles.join(",") === "finance,admin",
    "D-5 policy recorded: finance|admin, no automatic refund"
  )
  staticCheck(
    VOIDABLE_CHARGE_STATUSES.join(",") ===
      "requires_payment,processing,authorized",
    "only never-captured charges are voidable"
  )

  /** A commission at `deposit_pending` with one uncaptured deposit charge. */
  const makeCancellable = async (suffix: string) => {
    const ownerId = `${OWNER_PREFIX}_${suffix}_${Date.now()}`
    const customerActor = {
      kind: "customer" as const,
      id: ownerId,
      roles: [] as any[],
    }
    const created = await service.createCommission({
      owner_customer_id: ownerId,
      subject_type: "person",
      style_key: "classical",
      size_key: "24cm",
      finish_key: "sandstone",
      consent_version: SOURCE_PHOTO_CONSENT.version,
      actor: customerActor,
    })
    await service.transitionCommission({
      id: created.id,
      expected_status: "brief_received",
      expected_aggregate_version: 1,
      to_status: "review",
      actor: artist,
    })
    await service.transitionCommission({
      id: created.id,
      expected_status: "review",
      expected_aggregate_version: 2,
      to_status: "quote_sent",
      actor: finance,
    })
    const atDeposit = await service.transitionCommission({
      id: created.id,
      expected_status: "quote_sent",
      expected_aggregate_version: 3,
      to_status: "deposit_pending",
      actor: finance,
    })

    const chargeSnapshot = {
      schema_version: 1 as const,
      commission_id: created.id,
      purpose: "deposit" as const,
      amount_minor: DEPOSIT,
      currency_code: CURRENCY,
      pricing_version: "verify-cancel",
      commission_snapshot_sha256: "a".repeat(64),
      commission_aggregate_version_at_creation:
        atDeposit.commission.aggregate_version,
    }
    const charge = await service.createCommissionCharge({
      commission_id: created.id,
      purpose: "deposit",
      amount_minor: DEPOSIT,
      currency_code: CURRENCY,
      pricing_version: chargeSnapshot.pricing_version,
      pricing_snapshot: chargeSnapshot,
      snapshot_sha256: snapshotSha256(chargeSnapshot),
      commission_aggregate_version_at_creation:
        chargeSnapshot.commission_aggregate_version_at_creation,
    })

    return { ownerId, customerActor, commission: atDeposit.commission, charge }
  }

  const cancelFixture = await makeCancellable("cancel_open")

  await refuse(
    "artist cannot cancel",
    () =>
      service.transitionCommission({
        id: cancelFixture.commission.id,
        expected_status: "deposit_pending",
        expected_aggregate_version: cancelFixture.commission.aggregate_version,
        to_status: "cancelled",
        actor: artist,
        reason: "artist attempt",
      }),
    "FORBIDDEN_ROLE"
  )

  await refuse(
    "a cancellation needs a reason",
    () =>
      service.transitionCommission({
        id: cancelFixture.commission.id,
        expected_status: "deposit_pending",
        expected_aggregate_version: cancelFixture.commission.aggregate_version,
        to_status: "cancelled",
        actor: finance,
      }),
    "CANCELLATION_REASON_REQUIRED"
  )

  await refuse(
    "a customer cannot cancel",
    () =>
      service.transitionCommission({
        id: cancelFixture.commission.id,
        expected_status: "deposit_pending",
        expected_aggregate_version: cancelFixture.commission.aggregate_version,
        to_status: "cancelled",
        actor: cancelFixture.customerActor,
        reason: "customer attempt",
      }),
    "FORBIDDEN_ACTOR"
  )

  await check("finance cancels and the open charge is voided", async () => {
    const { result, errors } = await cancelCommissionWorkflow(container).run({
      input: {
        id: cancelFixture.commission.id,
        expected_status: "deposit_pending",
        expected_aggregate_version: cancelFixture.commission.aggregate_version,
        actor: finance,
        reason: "customer asked by phone",
      },
      throwOnError: false,
    })
    if (!result) {
      throw new Error((errors?.[0]?.error as Error)?.message ?? "cancel failed")
    }
    if (result.commission.status !== "cancelled") {
      throw new Error(`status ${result.commission.status}`)
    }
    if (result.event.public_message !== "customer asked by phone") {
      // `message` is projected onto the event's public message.
      throw new Error(`reason not recorded: ${result.event.public_message}`)
    }

    const charge = await service.retrieveChargeOrThrow(cancelFixture.charge.id)
    if (charge.status !== "canceled") throw new Error(`charge ${charge.status}`)

    const events = await service.listCommissionEventsFor(cancelFixture.commission.id)
    if (
      !events.some((event: any) => event.event_type === "payment:voided:deposit")
    ) {
      throw new Error("no void audit event")
    }
    if (
      events.some((event: any) =>
        String(event.event_type).includes("refund")
      )
    ) {
      throw new Error("cancellation wrote a refund event")
    }
  })

  await check("voidOpenCharge is idempotent and finance-only", async () => {
    const again = await service.voidOpenCharge({
      charge_id: cancelFixture.charge.id,
      actor: finance,
    })
    if (!again.alreadyVoided) throw new Error("second void was not a no-op")
    try {
      await service.voidOpenCharge({
        charge_id: cancelFixture.charge.id,
        actor: artist,
      })
      throw new Error("artist void succeeded")
    } catch (error) {
      if (!(error as Error).message.includes("FINANCE_ONLY")) throw error
    }
  })

  await refuse(
    "a cancelled commission cannot be cancelled again",
    () =>
      service.transitionCommission({
        id: cancelFixture.commission.id,
        expected_status: "cancelled",
        expected_aggregate_version: cancelFixture.commission.aggregate_version + 1,
        to_status: "cancelled",
        actor: finance,
        reason: "again",
      }),
    "ILLEGAL_TRANSITION"
  )

  await check("a captured deposit survives cancellation untouched", async () => {
    const fixture = await makeCancellable("cancel_captured")
    await service.attachChargePaymentCollection({
      charge_id: fixture.charge.id,
      payment_collection_id: "paycol_verify_cancel_capture",
      payment_session_id: "payses_verify_cancel_capture",
    })
    await service.claimChargeCapture({
      charge_id: fixture.charge.id,
      payment_collection_id: "paycol_verify_cancel_capture",
      payment_id: "pay_verify_cancel_capture",
      amount_minor: DEPOSIT,
      currency_code: CURRENCY,
      payment_event_key: "verify:cancel:capture",
      actor: system,
    })

    // The Admin board path: the same transition workflow voids, not refunds.
    const { result, errors } = await transitionCommissionWorkflow(container).run({
      input: {
        id: fixture.commission.id,
        expected_status: "deposit_pending",
        expected_aggregate_version: fixture.commission.aggregate_version,
        to_status: "cancelled",
        actor: finance,
        reason: "customer changed their mind",
      },
      throwOnError: false,
    })
    if (!result) {
      throw new Error((errors?.[0]?.error as Error)?.message ?? "cancel failed")
    }
    const charge = await service.retrieveChargeOrThrow(fixture.charge.id)
    if (charge.status !== "captured") throw new Error(`charge ${charge.status}`)
    await refuse(
      "a captured charge is not voidable",
      () =>
        service.voidOpenCharge({
          charge_id: fixture.charge.id,
          actor: finance,
        }),
      "CHARGE_NOT_VOIDABLE"
    )
  })

  /* §8.7.3 G2 — the link is written with the brief and enforced on customer
   * access. */

  const linkOwner = `${OWNER_PREFIX}_link_${Date.now()}`
  const linkCustomer = {
    kind: "customer" as const,
    id: linkOwner,
    roles: [] as any[],
  }
  const linked = await check("brief creation writes the customer link", async () => {
    const { result, errors } = await createCommissionWorkflow(container).run({
      input: {
        owner_customer_id: linkOwner,
        actor: linkCustomer,
        subject_type: "person",
        style_key: "classical",
        size_key: "24cm",
        finish_key: "sandstone",
        source_photo_consent: {
          accepted: true,
          consent_version: SOURCE_PHOTO_CONSENT.version,
        },
      },
      throwOnError: false,
    })
    if (!result) {
      throw new Error((errors?.[0]?.error as Error)?.message ?? "create failed")
    }
    if (!(await hasMatchingCustomerLink(container, result))) {
      throw new Error("no matching link row")
    }
    return result
  })

  if (linked) {
    await check("a dangling link is detected", async () => {
      await dismissCommissionCustomerLink(container, linked.id, linkOwner)
      if (await hasMatchingCustomerLink(container, linked)) {
        throw new Error("dismissed link still matched")
      }
      await createCommissionCustomerLink(container, linked.id, linkOwner)
      if (!(await hasMatchingCustomerLink(container, linked))) {
        throw new Error("re-created link did not match")
      }
    })

    await check("a missing link blocks a customer proof action", async () => {
      await dismissCommissionCustomerLink(container, linked.id, linkOwner)
      const { result, errors } = await transitionCommissionWorkflow(container).run({
        input: {
          id: linked.id,
          expected_status: "brief_received",
          expected_aggregate_version: linked.aggregate_version,
          to_status: "review",
          actor: linkCustomer,
        },
        throwOnError: false,
      })
      if (result) throw new Error("a customer without a link reached the guard")
      const message = (errors?.[0]?.error as Error)?.message ?? ""
      if (!message.includes("COMMISSION_NOT_FOUND")) {
        throw new Error(`expected COMMISSION_NOT_FOUND, got "${message}"`)
      }
      await createCommissionCustomerLink(container, linked.id, linkOwner)
      // With the link back, the same illegal-for-a-customer edge answers with
      // the transition verdict instead, proving the link guard let it through.
      const retried = await transitionCommissionWorkflow(container).run({
        input: {
          id: linked.id,
          expected_status: "brief_received",
          expected_aggregate_version: linked.aggregate_version,
          to_status: "review",
          actor: linkCustomer,
        },
        throwOnError: false,
      })
      const retriedMessage = (retried.errors?.[0]?.error as Error)?.message ?? ""
      // With the link back, the same brief_received>review edge answers the
      // actor verdict instead, proving the link guard let it through.
      if (!retriedMessage.includes("FORBIDDEN_ACTOR")) {
        throw new Error(`expected FORBIDDEN_ACTOR, got "${retriedMessage}"`)
      }
    })
  }

  /* ------------------------------------------------------------------ *
   * D-1: private asset delivery — proxied bytes, never a signed URL
   *
   * The byte reader is injected (no private bucket in this checkout), so what
   * is proven here is the authorization and response half: ownership + link
   * before anything else, one indistinguishable 404 for missing/foreign/
   * unavailable, a fixed MIME type, the five no-store/no-referrer headers, the
   * measured byte size as the read cap, and a coded 503 when storage is absent.
   * ------------------------------------------------------------------ */

  const deliveryAsset = await knex("commission_asset")
    .select("*")
    .where({ id: proofAssetId })
    .first()
  const deliveryCommission = await service.retrieveCommissionOrThrow(id)

  await check("the proof asset resolves to its private object and a server-composed name", async () => {
    if (deliveryAsset.state !== "available") throw new Error(deliveryAsset.state)
    const delivery = resolveDeliverableAsset({
      asset: deliveryAsset,
      commission: deliveryCommission,
      customerId: owner,
      linkMatched: true,
    })
    if (!delivery.ok) throw new Error(delivery.refusal)
    if (delivery.key !== deliveryAsset.quarantine_key) throw new Error("wrong object key")
    if (delivery.content_type !== "image/png") throw new Error(delivery.content_type)
    if (!/^forma-proof-r\d+\.png$/.test(delivery.filename)) {
      throw new Error(`filename ${delivery.filename}`)
    }
    // The customer's own display name never becomes a response filename.
    if (delivery.filename.includes("front")) throw new Error("display filename leaked")
  })

  await check("delivery refuses a foreign owner, a dangling link and a non-available state", async () => {
    const foreign = resolveDeliverableAsset({
      asset: deliveryAsset,
      commission: deliveryCommission,
      customerId: `${OWNER_PREFIX}_other`,
      linkMatched: true,
    })
    if (foreign.ok || foreign.refusal !== "ASSET_NOT_FOUND") {
      throw new Error("a foreign customer was not answered not-found")
    }
    const unlinked = resolveDeliverableAsset({
      asset: deliveryAsset,
      commission: deliveryCommission,
      customerId: owner,
      linkMatched: false,
    })
    if (unlinked.ok || unlinked.refusal !== "ASSET_NOT_FOUND") {
      throw new Error("a dangling link was not answered not-found")
    }
    // Ownership is decided before state, so the state never becomes an oracle.
    const foreignQuarantined = resolveDeliverableAsset({
      asset: { ...deliveryAsset, state: "quarantined" },
      commission: deliveryCommission,
      customerId: `${OWNER_PREFIX}_other`,
      linkMatched: true,
    })
    if (foreignQuarantined.ok || foreignQuarantined.refusal !== "ASSET_NOT_FOUND") {
      throw new Error("a foreign owner learned the asset state")
    }
    const quarantined = resolveDeliverableAsset({
      asset: { ...deliveryAsset, state: "quarantined" },
      commission: deliveryCommission,
      customerId: owner,
      linkMatched: true,
    })
    if (quarantined.ok || quarantined.refusal !== "ASSET_NOT_AVAILABLE") {
      throw new Error("an unscanned asset resolved")
    }
    const svg = resolveDeliverableAsset({
      asset: { ...deliveryAsset, content_type: "image/svg+xml" },
      commission: deliveryCommission,
      customerId: owner,
      linkMatched: true,
    })
    if (svg.ok || svg.refusal !== "UNSUPPORTED_MEDIA_TYPE") {
      throw new Error("a non-raster type resolved")
    }
    const keyless = resolveDeliverableAsset({
      asset: { ...deliveryAsset, quarantine_key: null, public_derivative_key: null },
      commission: deliveryCommission,
      customerId: owner,
      linkMatched: true,
    })
    if (keyless.ok || keyless.refusal !== "ASSET_OBJECT_MISSING") {
      throw new Error("a keyless row resolved")
    }
  })

  /** The route's own `req`/`res` contract, without an HTTP server. */
  const downloadWith = async (input: {
    auth?: { actor_id: string; actor_type: string } | null
    publicAssetId?: string
  }) => {
    const out = {
      status: 0,
      headers: {} as Record<string, string>,
      json: null as unknown,
      body: Buffer.alloc(0),
    }
    const res: any = {
      status(code: number) {
        out.status = code
        return res
      },
      setHeader(name: string, value: string) {
        out.headers[name.toLowerCase()] = String(value)
        return res
      },
      json(payload: unknown) {
        out.json = payload
        // `sendCommissionError` answers through `.json()`; mirror the bytes so a
        // "the two refusals are byte-identical" assertion compares real output.
        out.body = Buffer.from(JSON.stringify(payload))
        out.headers["content-type"] = "application/json"
        return res
      },
      send(payload: unknown) {
        out.body = Buffer.from(payload as Uint8Array)
        return res
      },
    }
    const req: any = {
      params: { public_asset_id: input.publicAssetId ?? deliveryAsset.public_asset_id },
      auth_context: input.auth ?? undefined,
      scope: container,
    }
    await downloadAssetContent(req, res)
    return out
  }

  const ownerAuth = { actor_id: owner, actor_type: "customer" }
  const reads: { key: string; maxBytes: number }[] = []

  injectMediaObjectReader({
    async read({ key, maxBytes }) {
      reads.push({ key, maxBytes })
      return { body: new Uint8Array(PHOTO), contentType: "image/png", byteSize: PHOTO.byteLength }
    },
  })

  await check("the owner downloads the exact bytes with the private-proxy headers", async () => {
    const response = await downloadWith({ auth: ownerAuth })
    if (response.status !== 200) throw new Error(JSON.stringify(response.json))
    if (!response.body.equals(PHOTO)) throw new Error("bytes differ from the stored object")
    const expected: Record<string, string> = {
      "content-type": "image/png",
      "content-length": String(PHOTO.byteLength),
      "cache-control": "private, no-store, max-age=0",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin",
    }
    for (const [name, value] of Object.entries(expected)) {
      if (response.headers[name] !== value) {
        throw new Error(`${name}=${response.headers[name] ?? "missing"}`)
      }
    }
    if (!/^inline; filename="forma-proof-r\d+\.png"$/.test(response.headers["content-disposition"] ?? "")) {
      throw new Error(`disposition ${response.headers["content-disposition"]}`)
    }
    const last = reads[reads.length - 1]
    if (last.key !== deliveryAsset.quarantine_key) throw new Error("read the wrong object")
    // The cap is the size finalize measured, not a client-supplied number.
    if (last.maxBytes !== deliveryAsset.byte_size) {
      throw new Error(`cap ${last.maxBytes} vs ${deliveryAsset.byte_size}`)
    }
  })

  await check("every customer refusal is the same coded 404", async () => {
    const foreign = await downloadWith({
      auth: { actor_id: `${OWNER_PREFIX}_other`, actor_type: "customer" },
    })
    const unknown = await downloadWith({ auth: ownerAuth, publicAssetId: "0f3b8c1e-5a64-4b8e-9a51-6f0f0d5f1a2b" })
    const malformed = await downloadWith({ auth: ownerAuth, publicAssetId: "not-an-id" })
    if (foreign.status !== 404 || unknown.status !== 404 || malformed.status !== 404) {
      throw new Error(`${foreign.status}/${unknown.status}/${malformed.status}`)
    }
    if (foreign.body.length === PHOTO.byteLength) throw new Error("a foreign read returned bytes")
    if (!foreign.body.equals(unknown.body) || !unknown.body.equals(malformed.body)) {
      throw new Error("the refusals are distinguishable")
    }
    const coded = (body: Buffer) => JSON.parse(body.toString("utf8")).code
    if (coded(foreign.body) !== "ASSET_NOT_FOUND") throw new Error(coded(foreign.body))

    // A dismissed Module Link is the same answer: the link is authorization,
    // not a hint that an asset exists.
    await dismissCommissionCustomerLink(container, deliveryCommission.id, owner)
    const unlinked = await downloadWith({ auth: ownerAuth })
    await createCommissionCustomerLink(container, deliveryCommission.id, owner)
    if (unlinked.status !== 404) throw new Error(`unlinked ${unlinked.status}`)
    if (!unlinked.body.equals(foreign.body)) throw new Error("the link refusal differs")
  })

  await check("an unauthenticated download is 401 and no storage is a coded 503", async () => {
    const anonymous = await downloadWith({})
    if (anonymous.status !== 401) throw new Error(String(anonymous.status))
    // 401 answers the coded JSON, never the object.
    if (anonymous.body.equals(PHOTO)) throw new Error("anonymous read returned bytes")
    const authCode = JSON.parse(anonymous.body.toString("utf8")).code
    if (authCode !== "AUTHENTICATION_REQUIRED") throw new Error(authCode)

    // `injectMediaObjectReader(null)` means "resolve from the environment", and
    // in a checkout with real buckets that resolves successfully — so the
    // unconfigured state has to be simulated by removing the environment it
    // reads, then restored. The reader is built per call, so nothing is cached.
    const signerEnv = [
      "R2_PRIVATE_ENDPOINT",
      "R2_UPLOAD_QUARANTINE_BUCKET",
      "R2_DOWNLOAD_SIGNER_ACCESS_KEY_ID",
      "R2_DOWNLOAD_SIGNER_SECRET_ACCESS_KEY",
    ] as const
    const saved = signerEnv.map((key) => [key, process.env[key]] as const)
    for (const key of signerEnv) delete process.env[key]

    injectMediaObjectReader(null)
    let unconfigured: Awaited<ReturnType<typeof downloadWith>> | undefined
    try {
      unconfigured = await downloadWith({ auth: ownerAuth })
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
    if (!unconfigured) throw new Error("the unconfigured download did not run")
    injectMediaObjectReader({
      async read() {
        return { body: new Uint8Array(PHOTO), contentType: "image/png", byteSize: PHOTO.byteLength }
      },
    })
    if (unconfigured.status !== 503) throw new Error(String(unconfigured.status))
    const code = JSON.parse(unconfigured.body.toString("utf8")).code
    if (code !== "MEDIA_NOT_CONFIGURED") throw new Error(code)
  })

  /* ------------------------------------------------------------------ *
   * §8.7.3 I: daily upload quota, and the Turnstile gate on creation
   * ------------------------------------------------------------------ */

  const insertQuotaAssets = async (commissionId: string, count: number, bytesEach: number) => {
    const rows = Array.from({ length: count }, () => ({
      id: `asset_quota_${randomUUID()}`,
      public_asset_id: randomUUID(),
      role: "source_photo",
      display_filename: "quota.png",
      content_type: "image/png",
      claimed_byte_size: bytesEach,
      byte_size: bytesEach,
      state: "available",
      virus_scan_state: "clean",
      commission_id: commissionId,
    }))
    await knex("commission_asset").insert(rows)
  }

  await check("the 41st photograph in a day is refused QUOTA_EXCEEDED, before a row exists", async () => {
    const quotaOwner = `${OWNER_PREFIX}_quota_${Date.now()}`
    const quotaCommission = await service.createCommission({
      owner_customer_id: quotaOwner,
      subject_type: "person",
      style_key: "classical",
      size_key: "24cm",
      finish_key: "sandstone",
      consent_version: "verify-v1",
      actor: { kind: "customer" as const, id: quotaOwner, roles: [] as any[] },
    })
    await createCommissionCustomerLink(container, quotaCommission.id, quotaOwner)
    await insertQuotaAssets(quotaCommission.id, 40, 1024)

    const { result, errors } = await createUploadIntentWorkflow(container).run({
      input: {
        commission_id: quotaCommission.id,
        actor: { kind: "customer" as const, id: quotaOwner, roles: [] as any[] },
        request: {
          role: "source_photo",
          content_type: "image/png",
          display_filename: "one-more.png",
          claimed_byte_size: 1024,
        },
        source_photo_consent: { consent_version: SOURCE_PHOTO_CONSENT.version },
      },
      throwOnError: false,
    })
    if (result) throw new Error("the 41st intent was signed")
    const message = String((errors?.[0]?.error as Error)?.message ?? "")
    if (!message.includes("QUOTA_EXCEEDED")) throw new Error(`refused with "${message}"`)

    const [{ count }] = await knex("commission_asset")
      .where({ commission_id: quotaCommission.id })
      .count()
    if (Number(count) !== 40) throw new Error(`${count} rows — a refused intent left one behind`)

    const error = (errors?.[0]?.error ?? {}) as any
    if (typeof error.retry_after_seconds !== "number" || error.retry_after_seconds < 1) {
      throw new Error("the refusal carries no retry hint")
    }
    if (!String(error.reset_at ?? "").endsWith("T00:00:00.000Z")) {
      throw new Error(`reset_at is ${error.reset_at}`)
    }
  })

  await check("the byte budget refuses before the object budget does", async () => {
    const quotaOwner = `${OWNER_PREFIX}_bytes_${Date.now()}`
    const quotaCommission = await service.createCommission({
      owner_customer_id: quotaOwner,
      subject_type: "person",
      style_key: "classical",
      size_key: "24cm",
      finish_key: "sandstone",
      consent_version: "verify-v1",
      actor: { kind: "customer" as const, id: quotaOwner, roles: [] as any[] },
    })
    await createCommissionCustomerLink(container, quotaCommission.id, quotaOwner)
    await insertQuotaAssets(quotaCommission.id, 1, 500 * 1024 * 1024)

    const { result, errors } = await createUploadIntentWorkflow(container).run({
      input: {
        commission_id: quotaCommission.id,
        actor: { kind: "customer" as const, id: quotaOwner, roles: [] as any[] },
        request: {
          role: "source_photo",
          content_type: "image/png",
          display_filename: "too-big.png",
          claimed_byte_size: 2048,
        },
        source_photo_consent: { consent_version: SOURCE_PHOTO_CONSENT.version },
      },
      throwOnError: false,
    })
    if (result) throw new Error("a 500 MiB day still accepted bytes")
    const message = String((errors?.[0]?.error as Error)?.message ?? "")
    if (!message.includes("QUOTA_EXCEEDED")) throw new Error(`refused with "${message}"`)
  })

  await check("the quota refusal reaches HTTP as 429 with Retry-After", async () => {
    const out = { status: 200, headers: {} as Record<string, string>, json: null as any }
    const res: any = {
      status(code: number) {
        out.status = code
        return res
      },
      setHeader(name: string, value: string) {
        out.headers[name.toLowerCase()] = String(value)
        return res
      },
      json(payload: unknown) {
        out.json = payload
        return res
      },
    }
    const error = new Error("QUOTA_EXCEEDED") as any
    error.type = "rate_limited"
    error.message = "QUOTA_EXCEEDED"
    error.code = "QUOTA_EXCEEDED"
    error.retry_after_seconds = 3600
    error.reset_at = new Date().toISOString()
    sendCommissionError(res, error)

    if (out.status !== 429) throw new Error(`status ${out.status}`)
    if (out.headers["retry-after"] !== "3600") throw new Error(`retry-after ${out.headers["retry-after"]}`)
    if (!out.json?.reset_at) throw new Error("no reset_at in the body")
    if (out.json?.code !== "QUOTA_EXCEEDED") throw new Error(`code ${out.json?.code}`)
  })

  /** The create route's own req/res contract, as the delete fixture does. */
  const createBriefWith = async (body: Record<string, unknown>) => {
    const out = { status: 200, headers: {} as Record<string, string>, json: null as any }
    const res: any = {
      status(code: number) {
        out.status = code
        return res
      },
      setHeader(name: string, value: string) {
        out.headers[name.toLowerCase()] = String(value)
        return res
      },
      json(payload: unknown) {
        out.json = payload
        return res
      },
    }
    const req: any = {
      scope: container,
      body,
      headers: {},
      ip: "203.0.113.7",
      auth_context: { actor_id: owner, actor_type: "customer" },
    }
    await createCommissionRoute(req, res)
    return out
  }

  const briefBody = {
    subject_type: "person",
    style_key: "classical",
    size_key: "24cm",
    finish_key: "sandstone",
    source_photo_consent: { accepted: true, consent_version: SOURCE_PHOTO_CONSENT.version },
  }

  await check("a new account without a challenge is refused 400 and creates nothing", async () => {
    const before = await knex("commission").where({ owner_customer_id: owner }).count()
    process.env.TURNSTILE_SECRET_KEY = "0x4AAAAAAA_verify_turnstile_secret"
    try {
      const out = await createBriefWith({ ...briefBody })
      if (out.status !== 400) throw new Error(`status ${out.status}`)
      if (out.json?.code !== "TURNSTILE_REQUIRED") throw new Error(`code ${out.json?.code}`)
    } finally {
      delete process.env.TURNSTILE_SECRET_KEY
    }
    const after = await knex("commission").where({ owner_customer_id: owner }).count()
    if (Number(after[0].count) !== Number(before[0].count)) {
      throw new Error("a challenge-less brief reached the database")
    }
  })

  await check("a solved challenge lets a new account through, a failed one is 403", async () => {
    const realFetch = globalThis.fetch
    process.env.TURNSTILE_SECRET_KEY = "0x4AAAAAAA_verify_turnstile_secret"
    try {
      let seen: { url: string; body: string } = { url: "", body: "" }
      globalThis.fetch = (async (url: string, init: RequestInit) => {
        seen = { url: String(url), body: String(init.body) }
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }) as unknown as typeof fetch

      const accepted = await createBriefWith({ ...briefBody, turnstile_token: "solved-token" })
      if (accepted.status !== 201) throw new Error(`solved → ${accepted.status}`)
      if (!seen.url.includes("challenges.cloudflare.com")) {
        throw new Error(
          `siteverify was not called (status=${accepted.status} code=${accepted.json?.code} secret=${process.env.TURNSTILE_SECRET_KEY ? "set" : "unset"})`
        )
      }
      if (!seen.body.includes("response=solved-token")) throw new Error("the token was not sent")

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ success: false }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch
      const rejected = await createBriefWith({ ...briefBody, turnstile_token: "bad-token" })
      if (rejected.status !== 403) throw new Error(`failed → ${rejected.status}`)
      if (rejected.json?.code !== "TURNSTILE_FAILED") throw new Error(`code ${rejected.json?.code}`)

      globalThis.fetch = (async () => {
        throw new TypeError("fetch failed")
      }) as unknown as typeof fetch
      const down = await createBriefWith({ ...briefBody, turnstile_token: "any-token" })
      if (down.status !== 503) throw new Error(`unreachable → ${down.status}`)
      if (down.json?.code !== "TURNSTILE_UNAVAILABLE") throw new Error(`code ${down.json?.code}`)
    } finally {
      globalThis.fetch = realFetch
      delete process.env.TURNSTILE_SECRET_KEY
    }
  })

  await check("a transition waits for a lock on its charge rows", async () => {
    // The payment precondition is derived from `commission_charge` rows, while
    // the status CAS covers only the commission row. Holding those rows must
    // therefore block the edge: without the lock the transition reads the
    // charges, commits while a hold/refund lands, and production starts on a
    // disputed deposit (or goods ship with an open hold).
    const fixture = await makeCancellable("lock_wait")
    // The edge needs the deposit precondition to *pass* once the lock is free,
    // so the commission is priced to the same split the charge claims.
    const priced = await service.setCommissionPrice({
      id: fixture.commission.id,
      expected_aggregate_version: fixture.commission.aggregate_version,
      snapshot: {
        schema_version: 1 as const,
        pricing_version: "verify-lock",
        currency_code: CURRENCY,
        total_minor: TOTAL,
        deposit_minor: DEPOSIT,
        balance_minor: BALANCE,
      },
      snapshot_sha256: snapshotSha256({
        schema_version: 1 as const,
        pricing_version: "verify-lock",
        currency_code: CURRENCY,
        total_minor: TOTAL,
        deposit_minor: DEPOSIT,
        balance_minor: BALANCE,
      }),
      actor: finance,
    })
    await service.attachChargePaymentCollection({
      charge_id: fixture.charge.id,
      payment_collection_id: "paycol_verify_lock",
      payment_session_id: "payses_verify_lock",
    })
    await service.claimChargeCapture({
      charge_id: fixture.charge.id,
      payment_collection_id: "paycol_verify_lock",
      payment_id: "pay_verify_lock",
      amount_minor: DEPOSIT,
      currency_code: CURRENCY,
      payment_event_key: `verify:lock:${Date.now()}`,
      actor: system,
    })

    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })

    const holder = knex.transaction(async (trx: any) => {
      await trx.raw("select id from commission_charge where commission_id = ? for update", [
        fixture.commission.id,
      ])
      await held
    })

    // Give the holder a moment to actually acquire the lock.
    await new Promise((resolve) => setTimeout(resolve, 150))

    const transition = service.transitionCommission({
      id: fixture.commission.id,
      expected_status: "deposit_pending",
      expected_aggregate_version: priced.aggregate_version,
      to_status: "sculpting",
      actor: system,
    })

    const first = await Promise.race([
      transition.then(
        () => "finished",
        (error) => `failed: ${(error as Error).message}`
      ),
      new Promise((resolve) => setTimeout(() => resolve("blocked"), 1_000)),
    ])

    release()
    await holder

    const second =
      first === "blocked"
        ? await transition.then(
            () => "finished",
            (error) => `failed: ${(error as Error).message}`
          )
        : first

    if (first !== "blocked") {
      throw new Error(`the transition did not wait for the charge lock (${first})`)
    }
    if (second !== "finished") {
      throw new Error(`the transition did not complete after the lock was released (${second})`)
    }
  })

  await check("two concurrent worker results cannot both settle an asset", async () => {
    // Two results can both read `processing`; only one CAS can match. Without a
    // state predicate on the write, both commit and the last one wins — with a
    // contradiction in the audit trail and one verdict silently overwriting the
    // other.
    const ownerId = `${OWNER_PREFIX}_race_${Date.now()}`
    const customerActor = { kind: "customer" as const, id: ownerId, roles: [] as any[] }
    const created = await service.createCommission({
      owner_customer_id: ownerId,
      subject_type: "person",
      style_key: "classical",
      size_key: "24cm",
      finish_key: "sandstone",
      consent_version: SOURCE_PHOTO_CONSENT.version,
      actor: customerActor,
    })

    // Direct service creation skips the link the create workflow writes, and the
    // upload path refuses an unlinked commission.
    await createCommissionCustomerLink(container, created.id, ownerId)

    const { result, errors } = await createUploadIntentWorkflow(container).run({
      input: {
        commission_id: created.id,
        actor: customerActor,
        request: {
          role: "source_photo",
          content_type: "image/png",
          display_filename: "race.png",
          claimed_byte_size: PHOTO.byteLength,
        },
        source_photo_consent: { consent_version: SOURCE_PHOTO_CONSENT.version },
        marketing_consent: null,
      },
      throwOnError: false,
    })
    if (!result) throw new Error((errors?.[0]?.error as Error)?.message ?? "intent failed")

    const row = await knex("commission_asset").select("*").where({ id: result.intent.asset_id }).first()
    memoryStorage.simulateBrowserUpload({
      key: row.staging_key,
      body: PHOTO,
      contentType: "image/png",
      intentToken: result.intent.upload_token,
      claimedByteSize: PHOTO.byteLength,
    })
    const { result: queued, errors: finalizeErrors } = await finalizeUploadWorkflow(
      container
    ).run({
      input: {
        commission_id: created.id,
        asset_id: row.id,
        actor: customerActor,
        claim: { claimed_byte_size: PHOTO.byteLength, client_sha256_claim: PHOTO_SHA },
      },
      throwOnError: false,
    })
    if (!queued) {
      throw new Error((finalizeErrors?.[0]?.error as Error)?.message ?? "finalize failed")
    }

    const settle = (outcome: "clean" | "rejected") =>
      service.applyWorkerResult({
        asset_id: row.id,
        outcome,
        reason_code: outcome === "clean" ? null : "E_RACE",
        byte_size: PHOTO.byteLength,
        sha256: PHOTO_SHA,
        object_key: row.quarantine_key,
        scanner_version: "verify-race",
      })

    // Force the race instead of hoping for one: hold the asset row so both calls
    // pass their pre-read (`processing`) and then block on the write. Released,
    // they run in sequence — and only a `state` predicate on the write keeps the
    // second from overwriting the first.
    let releaseRow!: () => void
    const rowHeld = new Promise<void>((resolve) => {
      releaseRow = resolve
    })
    const rowHolder = knex.transaction(async (trx: any) => {
      await trx.raw("select id from commission_asset where id = ? for update", [row.id])
      await rowHeld
    })
    await new Promise((resolve) => setTimeout(resolve, 150))

    const resultsPromise = Promise.allSettled([settle("clean"), settle("rejected")])
    await new Promise((resolve) => setTimeout(resolve, 150))
    releaseRow()
    await rowHolder

    const results = await resultsPromise
    const settled = results.filter((entry) => entry.status === "fulfilled").length
    const refused = results.filter((entry) => entry.status === "rejected").length
    if (settled !== 1 || refused !== 1) {
      throw new Error(`${settled} settled, ${refused} refused`)
    }

    const final = await knex("commission_asset").select("state").where({ id: row.id }).first()
    if (!["available", "rejected"].includes(final.state)) {
      throw new Error(`state ${final.state}`)
    }
  })

  await check("an upload intent waits for the owner's quota lock", async () => {
    // The daily budget is a read-then-insert; without a lock two intents both
    // read the same usage and both pass. The service takes a transaction-scoped
    // advisory lock on the owner, so a competing session must be waited out.
    const ownerId = `${OWNER_PREFIX}_quota_${Date.now()}`
    const quotaActor = { kind: "customer" as const, id: ownerId, roles: [] as any[] }
    const created = await service.createCommission({
      owner_customer_id: ownerId,
      subject_type: "person",
      style_key: "classical",
      size_key: "24cm",
      finish_key: "sandstone",
      consent_version: SOURCE_PHOTO_CONSENT.version,
      actor: quotaActor,
    })
    await createCommissionCustomerLink(container, created.id, ownerId)

    let releaseLock!: () => void
    const locked = new Promise<void>((resolve) => {
      releaseLock = resolve
    })
    const holder = knex.transaction(async (trx: any) => {
      await trx.raw("select pg_advisory_xact_lock(hashtextextended(?, 0))", [ownerId])
      await locked
    })
    await new Promise((resolve) => setTimeout(resolve, 150))

    const intent = createUploadIntentWorkflow(container).run({
      input: {
        commission_id: created.id,
        actor: quotaActor,
        request: {
          role: "source_photo",
          content_type: "image/png",
          display_filename: "quota.png",
          claimed_byte_size: PHOTO.byteLength,
        },
        source_photo_consent: { consent_version: SOURCE_PHOTO_CONSENT.version },
        marketing_consent: null,
      },
      throwOnError: false,
    })

    const first = await Promise.race([
      intent.then(
        (outcome: any) => (outcome?.result ? "finished" : "failed"),
        (error: unknown) => `threw: ${(error as Error).message}`
      ),
      new Promise((resolve) => setTimeout(() => resolve("blocked"), 1_000)),
    ])

    releaseLock()
    await holder

    if (first !== "blocked") {
      throw new Error(`the intent did not wait for the quota lock (${first})`)
    }
    const settled = (await intent) as any
    if (!settled?.result) throw new Error("the intent failed after the lock was released")
  })

  await check("fixtures removed", async () => {
    clearInjectedMediaServices()
    injectMediaObjectReader(null)
    await purgeFixtures()
    const remaining = await knex("commission").select("id").whereLike(
      "owner_customer_id",
      `${OWNER_PREFIX}%`
    )
    if (remaining.length > 0) throw new Error(`${remaining.length} fixture row(s) left`)
  })

  console.log(`\n${passes} passed, ${failures.length} failed`)
  if (failures.length > 0) {
    for (const failure of failures) console.error(`FAIL ${failure}`)
    throw new Error(`verify:commissions found ${failures.length} problem(s)`)
  }
  console.log("verify:commissions OK")
}
