import { createHash, createHmac } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"

import { ListObjectVersionsCommand, S3Client } from "@aws-sdk/client-s3"
import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import { SOURCE_PHOTO_CONSENT } from "../config/commission-consent"
import { resolveCommissions } from "../lib/commissions/container"
import { readPrivateMediaConfig, resolveMediaStorage } from "../lib/media"
import type { MediaStorage } from "../lib/media/storage"
import {
  COMMISSION_OBJECT_PREFIX,
  describeReport,
  planObjectReconciliation,
  removalPlan,
  type AssetExistenceRow,
  type ListedObject,
} from "../lib/media/object-existence"
import { redactLogText } from "../lib/security/redact"
import { COMMISSIONS_MODULE } from "../modules/commissions"
import type { CommissionActor } from "../modules/commissions/service"
import { createCommissionWorkflow } from "../workflows/commissions/create-commission"
import { createUploadIntentWorkflow } from "../workflows/commissions/create-upload-intent"
import { finalizeUploadWorkflow } from "../workflows/commissions/finalize-upload"

/* eslint-disable no-console */

/**
 * `pnpm --dir apps/medusa verify:security-gates`
 *
 * The Phase 3 sign-off gates from §8.7.5, as one repeatable pass/fail run.
 * The gate numbers below are the plan's own numbers (1-4, 8, 9, 10), which is
 * why they are not in ascending order: 5-7 belong to the Phase 4 quote flow and
 * 11 needs a deployed origin.
 * (§9.6 item 2358). The plan's sibling verifiers each prove one surface —
 * `verify:staff-access` the role matrix, `verify:route-hardening` the route
 * authentication sweep and the transport controls — so this script does not
 * re-assert them; it asserts the adversarial *commerce* cases the plan still
 * lists as "demonstrate", plus the two bucket-side gates:
 *
 *   1  two accounts cannot read or move each other's photos/proofs: every
 *      customer route answers one **byte-identical** 404 for a foreign id and a
 *      missing id (the plan asks for body equality, not just status equality);
 *   2  one captured payment resolves to one charge and one event, even when the
 *      same capture fact is delivered five times and concurrently;
 *   3  concurrent checkout creation of the same charge yields exactly one charge
 *      and one coded refusal — never two carts and never a 500;
 *   4  an approval bound to a replaced proof revision is refused `409`, and an
 *      approval racing itself lands exactly once;
 *   9  delete-on-request erases every stored version of every object, not just
 *      the live key, and leaves the tombstone;
 *   10 a database restored into an empty bucket is *detected* — the dangling
 *      reference is reported, and a live row's key is never in the removal plan;
 *   8  a real presigned URL never reaches the log sink (`X-Amz-Signature`), and
 *      the redactor strips it, plus bearer tokens, secrets and emails, from a
 *      line that carries them.
 *
 * Not covered here, deliberately, with the reason:
 *   - gate 2's *transport* half (Stripe redelivering through Medusa's native
 *     `/hooks/payment/stripe_stripe` route) needs the provider's own event
 *     fetch against the Stripe sandbox; it is a staging/manual step (§8.7.5
 *     gate 2). What is asserted here is the invariant that makes it safe (I4);
 *   - gate 5 (tampered cart metadata at `order.placed`), 6 and 7 (hostile
 *     parser fixtures, killed sandbox) belong to the Phase 4 quote flow, which
 *     does not exist yet;
 *   - gate 11 (deployed header smoke test) is `pnpm security:headers` against a
 *     deployed origin, not this local checkout;
 *   - "demonstrated on staging" itself: there is no staging deployment yet.
 *     Every assertion below runs against the running Medusa, Neon, Redis and the
 *     local S3 gateway in `DEV-STORAGE.md`.
 *
 * Start the gateway and the server, then run it:
 *   ~/.local/share/forma-dev-storage/start.sh
 *   pnpm --filter @forma/medusa dev
 *   pnpm --dir apps/medusa verify:security-gates
 *
 * It creates its own fixtures under one owner prefix and deletes them, and
 * every object it stores, before it exits.
 */

const BASE = (process.env.MEDUSA_VERIFY_URL ?? "http://127.0.0.1:9000").replace(/\/$/, "")
const OWNER_PREFIX = "cus_probe_gates"
const DIGEST = "b".repeat(64)

let passes = 0
const failures: string[] = []

async function check(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn()
    passes += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failures.push(`${name}: ${(error as Error).message}`)
    console.log(`  FAIL ${name}: ${(error as Error).message}`)
  }
}

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

/** The coded refusal from a rejected service/workflow call, or its raw text. */
async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
  } catch (error) {
    const shaped = error as {
      message?: string
      type?: string
      errors?: { error?: { message?: string } }[]
    }
    return shaped.errors?.[0]?.error?.message ?? shaped.message ?? String(error)
  }
  throw new Error("expected a refusal, the call resolved")
}

/** `knex(...)` is untyped here, so the row count is coerced in one place. */
async function countOf(query: any): Promise<number> {
  const rows = (await query.count("id as count")) as { count: string }[]
  return Number(rows[0]?.count ?? 0)
}

type HttpResult = {
  status: number
  headers: Headers
  text: string
  body: Record<string, unknown> | null
}

const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex")

/** A minimal PNG: real magic bytes, and small enough to sit in a fixture. */
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
)

export default async function verifySecurityGates({ container }: ExecArgs): Promise<void> {
  try {
    const health = await fetch(`${BASE}/health`)
    expect(health.ok, `Medusa answered ${health.status} on ${BASE} — start pnpm --filter @forma/medusa dev`)
  } catch (error) {
    throw new Error(`${(error as Error).message} — no Medusa on ${BASE}`)
  }

  const service = container.resolve(COMMISSIONS_MODULE) as any
  const knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any
  const storage = resolveMediaStorage(container)
  const config = readPrivateMediaConfig()

  const jwtSecret = process.env.JWT_SECRET
  expect(jwtSecret, "JWT_SECRET is not set; run this through `medusa exec`")

  const publishableRows: { token: string }[] = await knex("api_key as ak")
    .join("publishable_api_key_sales_channel as pk", "pk.publishable_key_id", "ak.id")
    .join("sales_channel as sc", "sc.id", "pk.sales_channel_id")
    .where("ak.type", "publishable")
    .whereNull("ak.revoked_at")
    .where("sc.name", "FORMA Storefront")
    .select("ak.token")
    .limit(1)
  const publishableKey = publishableRows[0]?.token
  expect(publishableKey, "no FORMA Storefront publishable key found; run the seed first")

  const run = Date.now().toString(36)
  /**
   * A per-run client address. The §8.7.3 I budgets are real and hourly, so a
   * fixed fixture address would make the next run inside the hour answer 429 on
   * assertions that expect 404. TEST-NET-3 is never routed.
   */
  /**
   * The §8.7.3 I budgets are hourly and keyed by client address as well as by
   * customer, so one fixed address is exhausted part-way through the matrix and
   * the later cases answer 429 for reasons the assertions do not describe. Each
   * call gets its own TEST-NET-3 address (never routed).
   */
  const ipBase = 1 + Math.floor(Math.random() * 200)
  let callIndex = 0
  const nextAddress = (): string => {
    callIndex += 1
    return `198.51.100.${((ipBase + callIndex - 1) % 250) + 1}`
  }

  const purgeFixtures = async (): Promise<void> => {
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
    await knex("customer_customer_commissions_commission").whereIn("commission_id", ids).del()
    await knex("commission_event").whereIn("commission_id", ids).del()
    await knex("commission_asset").whereIn("commission_id", ids).del()
    await knex("commission_charge").whereIn("commission_id", ids).del()
    await knex("commission").whereIn("id", ids).del()
  }

  /** Every object this script stored, so a failure cannot leave bytes behind. */
  const storedObjects: { bucket: "staging" | "quarantine"; key: string }[] = []
  const rememberObject = (bucket: "staging" | "quarantine", key: string | null) => {
    if (key) storedObjects.push({ bucket, key })
  }

  await purgeFixtures()

  /** A customer JWT the API's own verifier accepts. */
  const mintToken = (actorId: string): string => {
    const encode = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString("base64url")
    const header = encode({ alg: "HS256", typ: "JWT" })
    const now = Math.floor(Date.now() / 1000)
    const payload = encode({
      actor_id: actorId,
      actor_type: "customer",
      auth_identity_id: `authid_${actorId}`,
      app_metadata: {},
      user_metadata: {},
      iat: now,
      exp: now + 3600,
    })
    const signature = createHmac("sha256", jwtSecret as string)
      .update(`${header}.${payload}`)
      .digest("base64url")
    return `${header}.${payload}.${signature}`
  }

  const call = async (input: {
    method: string
    path: string
    token: string
    body?: unknown
  }): Promise<HttpResult> => {
    const headers: Record<string, string> = {
      "x-forwarded-for": nextAddress(),
      "content-type": "application/json",
      "x-publishable-api-key": publishableKey as string,
      authorization: `Bearer ${input.token}`,
      origin: "http://localhost:3000",
    }
    const response = await fetch(`${BASE}${input.path}`, {
      method: input.method,
      headers,
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
    })
    const text = await response.text()
    let body: Record<string, unknown> | null = null
    try {
      const parsed: unknown = JSON.parse(text)
      body = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null
    } catch {
      body = null
    }
    return { status: response.status, headers: response.headers, text, body }
  }

  const staff = (roles: CommissionActor["roles"]): CommissionActor => ({
    kind: "user",
    id: `user_probe_gates_${run}`,
    roles,
  })
  const FINANCE = staff(["finance", "admin"])
  const ARTIST = staff(["artist", "admin"])
  const SYSTEM: CommissionActor = { kind: "system", id: null, roles: ["finance"] }

  const makeCommission = async (owner: string): Promise<any> => {
    const { result } = await createCommissionWorkflow(container).run({
      input: {
        owner_customer_id: owner,
        subject_type: "person",
        style_key: "gates_style",
        size_key: "gates_size",
        finish_key: "gates_finish",
        source_photo_consent: {
          accepted: true,
          consent_version: SOURCE_PHOTO_CONSENT.version,
        },
        actor: { kind: "customer", id: owner, roles: [] },
      },
    })
    const created = (result as any)?.commission ?? result
    expect(created?.id, "create-commission returned no commission")
    return created
  }

  /** Drive the commission to where a deposit must exist, and capture it. */
  const driveToSculpting = async (commissionId: string): Promise<void> => {
    let current = await service.retrieveCommissionOrThrow(commissionId)
    const step = async (to: string, actor: CommissionActor) => {
      const moved = await service.transitionCommission({
        id: commissionId,
        expected_status: current.status,
        expected_aggregate_version: current.aggregate_version,
        to_status: to,
        actor,
      })
      current = moved.commission
    }
    await step("review", ARTIST)
    await step("quote_sent", FINANCE)
    current = await service.setCommissionPrice({
      id: commissionId,
      expected_aggregate_version: current.aggregate_version,
      snapshot: {
        schema_version: 1,
        pricing_version: `gates-v1-${run}`,
        currency_code: "ron",
        total_minor: 20000,
        deposit_minor: 8000,
        balance_minor: 12000,
      },
      snapshot_sha256: DIGEST,
      actor: FINANCE,
    })
    await step("deposit_pending", FINANCE)

    const deposit = await service.createCommissionCharge({
      commission_id: commissionId,
      purpose: "deposit",
      amount_minor: 8000,
      currency_code: "ron",
      pricing_version: `gates-v1-${run}`,
      pricing_snapshot: { schema_version: 1 },
      snapshot_sha256: DIGEST,
      commission_aggregate_version_at_creation: current.aggregate_version,
    })
    await service.attachChargePaymentCollection({
      charge_id: deposit.id,
      payment_collection_id: `paycol_probe_${deposit.id}`,
    })
    await service.claimChargeCapture({
      charge_id: deposit.id,
      payment_collection_id: `paycol_probe_${deposit.id}`,
      payment_id: `pay_probe_${deposit.id}`,
      amount_minor: 8000,
      currency_code: "ron",
      payment_event_key: `capture:${deposit.id}`,
      actor: FINANCE,
    })
    await step("sculpting", SYSTEM)
  }

  /**
   * An asset that finished the real pipeline: intent → presigned PUT → finalize
   * (quarantine copy) → queued → clean worker result. The bytes are real, so the
   * erasure gate below removes real object versions.
   */
  const uploadAsset = async (input: {
    commissionId: string
    owner: string
    role: "source_photo" | "proof" | "final"
    actor: CommissionActor
  }): Promise<{ asset: any; byteSize: number }> => {
    const commissionRow = await service.retrieveCommissionOrThrow(input.commissionId)
    expect(
      commissionRow.owner_customer_id === input.owner,
      "the fixture commission is not owned by the account the case names"
    )
    const { result } = await createUploadIntentWorkflow(container).run({
      input: {
        commission_id: input.commissionId,
        actor: input.actor,
        request: {
          role: input.role,
          content_type: "image/png",
          display_filename: "gate-fixture.png",
          claimed_byte_size: PNG_BYTES.byteLength,
        },
        source_photo_consent:
          input.role === "source_photo" && input.actor.kind === "customer"
            ? { consent_version: SOURCE_PHOTO_CONSENT.version }
            : null,
      },
    } as any)

    const asset = (result as any).asset
    const intent = (result as any).intent as {
      upload_url?: string
      required_headers?: Record<string, string>
    }
    expect(asset?.id && intent?.upload_url, "create-upload-intent returned no asset/upload_url")
    // Record the keys as soon as they exist: a case that fails between the PUT
    // and the final read must still leave the bucket as it found it.
    rememberObject("staging", asset.staging_key ?? null)

    // The signed PUT must carry exactly the headers the intent names (the
    // content type and the intent token are both in the signature).
    const put = await fetch(intent.upload_url as string, {
      method: "PUT",
      headers: intent.required_headers as Record<string, string>,
      body: new Uint8Array(PNG_BYTES),
    })
    expect(put.ok, `presigned PUT answered ${put.status}`)

    const finalized = await finalizeUploadWorkflow(container).run({
      input: {
        commission_id: input.commissionId,
        asset_id: asset.id,
        actor: input.actor,
        claim: { claimed_byte_size: PNG_BYTES.byteLength },
      },
    } as any)
    expect((finalized.result as any)?.asset, "finalize returned no asset")
    rememberObject("quarantine", (finalized.result as any).asset.quarantine_key ?? null)
    rememberObject("staging", (finalized.result as any).asset.staging_key ?? null)
    // Finalize already queued the job (`uploaded -> processing`), so the only
    // thing left is the worker's own verdict on the quarantined bytes.
    const queued = await service.retrieveAssetOrThrow(asset.id)
    expect(queued.state === "processing", `finalize left the asset in ${queued.state}`)
    await service.applyWorkerResult({
      asset_id: asset.id,
      outcome: "clean",
      byte_size: PNG_BYTES.byteLength,
      sha256: sha256(PNG_BYTES),
      object_key: queued.quarantine_key ?? null,
      preview_key: null,
      scanner_version: "gates-verifier",
    })

    const row = await service.retrieveAssetOrThrow(asset.id)
    rememberObject("staging", row.staging_key)
    rememberObject("quarantine", row.quarantine_key)
    return { asset: row, byteSize: PNG_BYTES.byteLength }
  }

  try {
    /* ================================================================== *
     * Gate 1 — two accounts, one byte-identical answer
     * ================================================================== */
    console.log("\ngate 1: two-account IDOR matrix (byte-identical refusals)")

    const ownerA = `${OWNER_PREFIX}_${run}_a`
    const ownerB = `${OWNER_PREFIX}_${run}_b`
    const commissionA = await makeCommission(ownerA)
    await makeCommission(ownerB)
    const assetA = await uploadAsset({
      commissionId: commissionA.id,
      owner: ownerA,
      role: "source_photo",
      actor: { kind: "customer", id: ownerA, roles: [] },
    })

    const tokenA = mintToken(ownerA)
    /**
     * Each case asks as a *different* stranger. The §8.7.3 I budgets are keyed by
     * customer as well as by address and the proof/checkout families share one
     * small burst, so one fixed attacker would answer `429` halfway down the
     * matrix. What the ownership check answers must not depend on who asks.
     */
    let stranger = 0
    const strangerToken = (): string => mintToken(`${OWNER_PREFIX}_${run}_stranger_${(stranger += 1)}`)
    const missingId = `01GATESMISSING${run.toUpperCase()}`

    await check("the owner can read her own commission (positive control)", async () => {
      const own = await call({ method: "GET", path: `/store/custom/commissions/${commissionA.id}`, token: tokenA })
      expect(own.status === 200, `owner GET answered ${own.status}`)
    })

    /**
     * Each entry is one request shape. `foreign` is the same request pointed at
     * account A's id by account B; `missing` is pointed at an id that does not
     * exist. The bodies must be equal byte for byte, so no route can be used as
     * an existence oracle.
     */
    const idorCases: { name: string; method: string; path: (id: string, assetId: string) => string; body?: unknown }[] = [
      { name: "GET commission", method: "GET", path: (id) => `/store/custom/commissions/${id}` },
      {
        name: "POST upload-intents",
        method: "POST",
        path: (id) => `/store/custom/commissions/${id}/assets/upload-intents`,
        body: {
          role: "source_photo",
          content_type: "image/png",
          display_filename: "probe.png",
          claimed_byte_size: 128,
        },
      },
      {
        name: "POST finalize",
        method: "POST",
        path: (id, assetId) => `/store/custom/commissions/${id}/assets/${assetId}/finalize`,
        body: { claimed_byte_size: PNG_BYTES.byteLength },
      },
      {
        name: "POST proof approval",
        method: "POST",
        path: (id) => `/store/custom/commissions/${id}/proof/approval`,
        body: { expected_aggregate_version: 1, proof_revision: 1 },
      },
      {
        name: "POST proof changes",
        method: "POST",
        path: (id) => `/store/custom/commissions/${id}/proof/changes`,
        body: { expected_aggregate_version: 1, proof_revision: 1, message: "probe" },
      },
      {
        name: "POST deposit checkout",
        method: "POST",
        path: (id) => `/store/custom/commissions/${id}/checkout/deposit`,
        body: {},
      },
      {
        name: "POST balance checkout",
        method: "POST",
        path: (id) => `/store/custom/commissions/${id}/checkout/balance`,
        body: {},
      },
      {
        name: "DELETE asset",
        method: "DELETE",
        path: (id, assetId) => `/store/custom/commissions/${id}/assets/${assetId}`,
      },
      {
        name: "DELETE marketing consent",
        method: "DELETE",
        path: (id, assetId) => `/store/custom/commissions/${id}/assets/${assetId}/marketing-consent`,
      },
    ]

    for (const idor of idorCases) {
      await check(`${idor.name} is 404 for both a foreign and a missing id, same bytes`, async () => {
        const foreign = await call({
          method: idor.method,
          path: idor.path(commissionA.id, assetA.asset.id),
          token: strangerToken(),
          body: idor.body,
        })
        const missing = await call({
          method: idor.method,
          path: idor.path(missingId, `asset_gates_missing_${run}`),
          token: strangerToken(),
          body: idor.body,
        })
        expect(foreign.status === 404, `foreign answered ${foreign.status}: ${foreign.text.slice(0, 120)}`)
        expect(missing.status === 404, `missing answered ${missing.status}`)
        expect(
          foreign.text === missing.text,
          `bodies differ: foreign ${foreign.text.slice(0, 80)} vs missing ${missing.text.slice(0, 80)}`
        )
        expect(
          (foreign.body as any)?.code === "COMMISSION_NOT_FOUND" ||
            (foreign.body as any)?.code === "ASSET_NOT_FOUND",
          `unexpected code ${String((foreign.body as any)?.code)}`
        )
      })
    }

    await check("the private asset resolver is 404 for a foreign public_asset_id and a missing one", async () => {
      const foreign = await call({
        method: "GET",
        path: `/store/custom/commissions/assets/${assetA.asset.public_asset_id}/content`,
        token: strangerToken(),
      })
      const missing = await call({
        method: "GET",
        path: `/store/custom/commissions/assets/pub_gates_missing_${run}/content`,
        token: strangerToken(),
      })
      expect(foreign.status === 404, `foreign answered ${foreign.status}`)
      expect(missing.status === 404, `missing answered ${missing.status}`)
      expect(foreign.text === missing.text, "the content route distinguishes foreign from missing")
    })

    await check("a foreign customer cannot tombstone A's asset (it still exists)", async () => {
      const row = await service.retrieveAssetOrThrow(assetA.asset.id)
      expect(row.state !== "deleted", "account B deleted account A's photograph")
    })

    /* ================================================================== *
     * Gate 2 — one captured payment, one charge, one event (×5 + concurrent)
     * ================================================================== */
    console.log("\ngate 2: duplicate capture delivery resolves once")

    /**
     * A commission with one deposit charge attached to its (fake) payment
     * collection. The collection has to be linked first: the claim compares the
     * collection on the row, so an unattached charge is refused
     * `CHARGE_COLLECTION_MISMATCH` before any capture question is asked.
     */
    const chargeFixture = async (suffix: string) => {
      const commission = await makeCommission(`${OWNER_PREFIX}_${run}_${suffix}`)
      const charge = await service.createCommissionCharge({
        commission_id: commission.id,
        purpose: "deposit",
        amount_minor: 5000,
        currency_code: "ron",
        pricing_version: `gates-v1-${run}`,
        pricing_snapshot: { schema_version: 1 },
        snapshot_sha256: DIGEST,
        commission_aggregate_version_at_creation: commission.aggregate_version,
      })
      await service.attachChargePaymentCollection({
        charge_id: charge.id,
        payment_collection_id: `paycol_probe_${charge.id}`,
      })
      return { commission, charge }
    }

    await check("the same capture delivered five times writes one event and one claim", async () => {
      const { commission, charge } = await chargeFixture("c1")
      const paymentEventKey = `capture:${charge.id}`
      const claim = () =>
        service.claimChargeCapture({
          charge_id: charge.id,
          payment_collection_id: `paycol_probe_${charge.id}`,
          payment_id: `pay_probe_${charge.id}`,
          amount_minor: 5000,
          currency_code: "ron",
          payment_event_key: paymentEventKey,
          actor: FINANCE,
        })

      const first = await claim()
      expect(first.alreadyClaimed === false, "the first claim did not capture")
      for (let delivery = 2; delivery <= 5; delivery += 1) {
        const again = await claim()
        expect(again.alreadyClaimed === true, `delivery ${delivery} captured a second time`)
      }

      const captureEvents = await countOf(
        knex("commission_event").where({
          commission_id: commission.id,
          payment_event_key: paymentEventKey,
        })
      )
      expect(captureEvents === 1, `${captureEvents} capture events for one payment`)
    })

    await check("two concurrent deliveries of one capture leave one event", async () => {
      const { commission, charge } = await chargeFixture("c2")
      const paymentEventKey = `capture:${charge.id}`
      const claim = () =>
        service.claimChargeCapture({
          charge_id: charge.id,
          payment_collection_id: `paycol_probe_${charge.id}`,
          payment_id: `pay_probe_${charge.id}`,
          amount_minor: 5000,
          currency_code: "ron",
          payment_event_key: paymentEventKey,
          actor: FINANCE,
        })

      const settled = await Promise.allSettled([claim(), claim()])
      const fulfilled = settled.filter((outcome) => outcome.status === "fulfilled")
      expect(fulfilled.length >= 1, "neither concurrent claim succeeded")
      const newlyClaimed = fulfilled.filter(
        (outcome) => (outcome as PromiseFulfilledResult<any>).value.alreadyClaimed === false
      )
      expect(newlyClaimed.length === 1, `${newlyClaimed.length} claims wrote a capture`)
      for (const outcome of settled) {
        if (outcome.status === "rejected") {
          const message = (outcome.reason as { message?: string }).message ?? ""
          expect(
            ["STALE_CHARGE", "CHARGE_ALREADY_CAPTURED"].includes(message),
            `the losing delivery failed as ${message}`
          )
        }
      }

      // Whatever the loser was told, the caller's retry converges on the same
      // single capture — the property that makes a provider redelivery safe.
      const retry = await claim()
      expect(retry.alreadyClaimed === true, "the retry after a raced delivery did not converge")

      const concurrentEvents = await countOf(
        knex("commission_event").where({
          commission_id: commission.id,
          payment_event_key: paymentEventKey,
        })
      )
      expect(concurrentEvents === 1, `${concurrentEvents} events from a concurrent pair`)
    })

    await check("an amount and a currency mismatch are refused and capture nothing", async () => {
      const { charge } = await chargeFixture("c3")
      const base = {
        charge_id: charge.id,
        payment_collection_id: `paycol_probe_${charge.id}`,
        payment_id: `pay_probe_${charge.id}`,
        amount_minor: 5000,
        currency_code: "ron",
        actor: FINANCE,
      }

      const wrongAmount = await refusal(
        service.claimChargeCapture({ ...base, amount_minor: 4999, payment_event_key: `capture:${charge.id}` })
      )
      expect(wrongAmount === "AMOUNT_MISMATCH", `wrong amount answered ${wrongAmount}`)

      const wrongCurrency = await refusal(
        service.claimChargeCapture({ ...base, currency_code: "usd", payment_event_key: `capture:${charge.id}` })
      )
      expect(wrongCurrency === "CURRENCY_MISMATCH", `wrong currency answered ${wrongCurrency}`)

      const row = await service.retrieveChargeOrThrow(charge.id)
      expect(row.status === "processing", `a refused mismatch moved the charge to ${row.status}`)
      expect(row.amount_captured_minor === null, "a refused mismatch recorded a captured amount")
    })

    await check("an out-of-order refund is refused, and a partial one holds the charge once", async () => {
      const { charge } = await chargeFixture("c4")

      // A refund delivered before the capture: the charge is not refundable, and
      // nothing is recorded under the refund's event key.
      const early = await refusal(
        service.applyChargeRefundState({
          charge_id: charge.id,
          net_captured_minor: 0,
          refund_event_key: `refund:${charge.id}:early`,
          actor: FINANCE,
        })
      )
      expect(early === "CHARGE_NOT_REFUNDABLE", `an uncaptured refund answered ${early}`)

      await service.claimChargeCapture({
        charge_id: charge.id,
        payment_collection_id: `paycol_probe_${charge.id}`,
        payment_id: `pay_probe_${charge.id}`,
        amount_minor: 5000,
        currency_code: "ron",
        payment_event_key: `capture:${charge.id}`,
        actor: FINANCE,
      })

      const refundKey = `refund:${charge.id}`
      const partial = await service.applyChargeRefundState({
        charge_id: charge.id,
        net_captured_minor: 2000,
        refund_event_key: refundKey,
        actor: FINANCE,
      })
      expect(partial.charge.status === "partially_refunded", `partial refund left ${partial.charge.status}`)
      expect(partial.charge.payment_hold === true, "a refund did not raise the payment hold")
      expect(partial.alreadyRecorded === false, "the first refund was reported as a replay")

      const replay = await service.applyChargeRefundState({
        charge_id: charge.id,
        net_captured_minor: 2000,
        refund_event_key: refundKey,
        actor: FINANCE,
      })
      expect(replay.alreadyRecorded === true, "a replayed refund wrote a second event")

      const refundEvents = await countOf(
        knex("commission_event").where({ commission_id: charge.commission_id, payment_event_key: refundKey })
      )
      expect(refundEvents === 1, `${refundEvents} refund events for one refund`)
    })

    /* ================================================================== *
     * Gate 3 — concurrent checkout creation yields one charge
     * ================================================================== */
    console.log("\ngate 3: concurrent balance checkout creates one charge")

    await check("two concurrent charge creations leave one row and one coded refusal", async () => {
      const commission = await makeCommission(`${OWNER_PREFIX}_${run}_d`)
      const create = () =>
        service.createCommissionCharge({
          commission_id: commission.id,
          purpose: "balance",
          amount_minor: 7000,
          currency_code: "ron",
          pricing_version: `gates-v1-${run}`,
          pricing_snapshot: { schema_version: 1 },
          snapshot_sha256: DIGEST,
          commission_aggregate_version_at_creation: 1,
        })

      const settled = await Promise.allSettled([create(), create()])
      const fulfilled = settled.filter((outcome) => outcome.status === "fulfilled")
      expect(fulfilled.length === 1, `${fulfilled.length} of two concurrent creations succeeded`)
      for (const outcome of settled) {
        if (outcome.status === "rejected") {
          const message = (outcome.reason as { message?: string }).message ?? ""
          expect(
            message === "ACTIVE_CHARGE_EXISTS",
            `the loser failed as ${message} instead of a coded 409`
          )
        }
      }

      const activeCharges = await countOf(
        knex("commission_charge")
          .where({ commission_id: commission.id, purpose: "balance" })
          .whereNotIn("status", ["canceled", "expired", "mismatch_resolved"])
      )
      expect(activeCharges === 1, `ended with ${activeCharges} active balance charges`)
    })

    /* ================================================================== *
     * Gate 4 — an approval bound to a replaced proof revision is refused
     * ================================================================== */
    console.log("\ngate 4: proof revision race")

    const ownerE = `${OWNER_PREFIX}_${run}_e`
    const commissionE = await makeCommission(ownerE)
    await driveToSculpting(commissionE.id)
    const proofAsset = await uploadAsset({
      commissionId: commissionE.id,
      owner: ownerE,
      role: "proof",
      actor: ARTIST,
    })

    const revisionOne = await service.createProofRevision({
      id: commissionE.id,
      expected_status: "sculpting",
      expected_aggregate_version: (await service.retrieveCommissionOrThrow(commissionE.id)).aggregate_version,
      asset_id: proofAsset.asset.id,
      actor: ARTIST,
    })
    const afterRevisionOne = revisionOne.commission

    await check("revision 1 is at proof_sent and an approval for revision 0 is refused", async () => {
      expect(afterRevisionOne.status === "proof_sent", `status is ${afterRevisionOne.status}`)
      expect(revisionOne.proof_revision === 1, `revision is ${revisionOne.proof_revision}`)
      const code = await refusal(
        service.transitionCommission({
          id: commissionE.id,
          expected_status: "proof_sent",
          expected_aggregate_version: afterRevisionOne.aggregate_version,
          to_status: "approved",
          actor: { kind: "customer", id: ownerE, roles: [] },
          proof_revision: 0,
        })
      )
      expect(["STALE_PROOF", "STALE_STATE"].includes(code), `revision 0 answered ${code}`)
    })

    await check("an approval racing itself lands exactly once", async () => {
      const tokens = {
        expected_status: "proof_sent",
        expected_aggregate_version: afterRevisionOne.aggregate_version,
        to_status: "approved",
        actor: { kind: "customer" as const, id: ownerE, roles: [] as CommissionActor["roles"] },
        proof_revision: 1,
      }
      const settled = await Promise.allSettled([
        service.transitionCommission({ id: commissionE.id, ...tokens }),
        service.transitionCommission({ id: commissionE.id, ...tokens }),
      ])
      const fulfilled = settled.filter((outcome) => outcome.status === "fulfilled")
      expect(fulfilled.length === 1, `${fulfilled.length} of two racing approvals succeeded`)
      const approvals = await countOf(
        knex("commission_event").where({ commission_id: commissionE.id, to_status: "approved" })
      )
      expect(approvals === 1, `${approvals} approval events`)
    })

    await check("a replacement proof invalidates an in-flight approval for the old revision", async () => {
      // A fresh commission: the one above is already approved, which is past the
      // proof edges by design.
      const ownerF = `${OWNER_PREFIX}_${run}_f`
      const commissionF = await makeCommission(ownerF)
      await driveToSculpting(commissionF.id)
      const proofOne = await uploadAsset({
        commissionId: commissionF.id,
        owner: ownerF,
        role: "proof",
        actor: ARTIST,
      })
      const firstRevision = await service.createProofRevision({
        id: commissionF.id,
        expected_status: "sculpting",
        expected_aggregate_version: (await service.retrieveCommissionOrThrow(commissionF.id)).aggregate_version,
        asset_id: proofOne.asset.id,
        actor: ARTIST,
      })
      const revisionOneVersion = firstRevision.commission.aggregate_version

      const changes = await service.transitionCommission({
        id: commissionF.id,
        expected_status: "proof_sent",
        expected_aggregate_version: revisionOneVersion,
        to_status: "changes_requested",
        actor: { kind: "customer", id: ownerF, roles: [] },
        proof_revision: 1,
        reason: "the profile should be softer",
      })

      // The plan's machine goes changes_requested > sculpting > proof_sent; a
      // second pod is sent from sculpting, never straight from changes_requested.
      const restarted = await service.transitionCommission({
        id: commissionF.id,
        expected_status: "changes_requested",
        expected_aggregate_version: changes.commission.aggregate_version,
        to_status: "sculpting",
        actor: ARTIST,
      })
      const proofTwo = await uploadAsset({
        commissionId: commissionF.id,
        owner: ownerF,
        role: "proof",
        actor: ARTIST,
      })
      const secondRevision = await service.createProofRevision({
        id: commissionF.id,
        expected_status: "sculpting",
        expected_aggregate_version: restarted.commission.aggregate_version,
        asset_id: proofTwo.asset.id,
        actor: ARTIST,
      })
      expect(secondRevision.proof_revision === 2, `second revision is ${secondRevision.proof_revision}`)

      // The tokens from revision 1 are stale on both counts: the aggregate
      // version moved and the proof was replaced.
      const stale = await refusal(
        service.transitionCommission({
          id: commissionF.id,
          expected_status: "proof_sent",
          expected_aggregate_version: revisionOneVersion,
          to_status: "approved",
          actor: { kind: "customer", id: ownerF, roles: [] },
          proof_revision: 1,
        })
      )
      expect(["STALE_STATE", "STALE_PROOF"].includes(stale), `the stale approval answered ${stale}`)

      const row = await service.retrieveCommissionOrThrow(commissionF.id)
      expect(row.status === "proof_sent", `the stale approval moved the commission to ${row.status}`)
      expect(row.proof_revision === 2, `proof_revision is ${row.proof_revision}`)

      // The current revision is still approvable: the refusal above was about
      // the stale tokens, not about approval being broken.
      const approved = await service.transitionCommission({
        id: commissionF.id,
        expected_status: "proof_sent",
        expected_aggregate_version: row.aggregate_version,
        to_status: "approved",
        actor: { kind: "customer", id: ownerF, roles: [] },
        proof_revision: 2,
      })
      expect(approved.commission.status === "approved", `approving revision 2 left ${approved.commission.status}`)
    })

    /* ================================================================== *
     * Gate 6 — delete-on-request erases every version and tombstones
     * ================================================================== */
    console.log("\ngate 9: delete-on-request erases every object version, and leaves a tombstone")

    const ownerG = `${OWNER_PREFIX}_${run}_g`
    const commissionG = await makeCommission(ownerG)
    const erasable = await uploadAsset({
      commissionId: commissionG.id,
      owner: ownerG,
      role: "source_photo",
      actor: { kind: "customer", id: ownerG, roles: [] },
    })
    const versionClient = new S3Client({
      region: config.storage.region || "auto",
      endpoint: config.storage.endpoint,
      forcePathStyle: true,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      credentials: {
        accessKeyId: config.storage.quarantineAccessKeyId,
        secretAccessKey: config.storage.quarantineSecretAccessKey,
      },
    })
    const quarantineVersions = async (key: string): Promise<number> => {
      const listed = await versionClient.send(
        new ListObjectVersionsCommand({ Bucket: config.storage.quarantineBucket, Prefix: key })
      )
      return (
        (listed.Versions ?? []).filter((version) => version.Key === key).length +
        (listed.DeleteMarkers ?? []).filter((marker) => marker.Key === key).length
      )
    }

    await check("the uploaded object really carries versions in the bucket", async () => {
      const key = (await service.retrieveAssetOrThrow(erasable.asset.id)).quarantine_key
      expect(key, "the finalized asset has no quarantine key")
      const count = await quarantineVersions(key as string)
      expect(count >= 1, `${count} versions for a finalized object`)
    })

    await check("delete-on-request answers 200, erases every version and tombstones the row", async () => {
      const before = await service.retrieveAssetOrThrow(erasable.asset.id)
      const quarantineKey = before.quarantine_key as string
      const stagingKey = before.staging_key as string | null

      const response = await call({
        method: "DELETE",
        path: `/store/custom/commissions/${commissionG.id}/assets/${erasable.asset.id}`,
        token: mintToken(ownerG),
      })
      expect(response.status === 200, `DELETE answered ${response.status}: ${response.text.slice(0, 160)}`)

      const after = await service.retrieveAssetOrThrow(erasable.asset.id)
      expect(after.state === "deleted", `row state is ${after.state}`)
      expect(after.object_key === null, "the tombstone kept object_key")
      expect(after.quarantine_key === null, "the tombstone kept quarantine_key")

      expect((await quarantineVersions(quarantineKey)) === 0, "a version of the quarantined object survived")
      if (stagingKey) {
        expect((await storage.head("staging", stagingKey)) === null, "the staging copy survived")
      }
      expect((await storage.head("quarantine", quarantineKey)) === null, "the quarantined object is still readable")
    })

    await check("a replayed delete is a no-op and writes no second event", async () => {
      const events = async () =>
        await countOf(
          knex("commission_event").where({
            commission_id: commissionG.id,
            event_type: "asset_deleted_on_request",
          })
        )
      const before = await events()
      const replay = await call({
        method: "DELETE",
        path: `/store/custom/commissions/${commissionG.id}/assets/${erasable.asset.id}`,
        token: mintToken(ownerG),
      })
      expect(replay.status === 200, `replayed DELETE answered ${replay.status}`)
      expect((await events()) === before, "the replay wrote a second deletion event")
    })

    /* ================================================================== *
     * Gate 7 — a restore into an empty bucket is detected
     * ================================================================== */
    console.log("\ngate 10: restore drill (database present, objects gone)")

    const ownerH = `${OWNER_PREFIX}_${run}_h`
    const commissionH = await makeCommission(ownerH)
    const drill = await uploadAsset({
      commissionId: commissionH.id,
      owner: ownerH,
      role: "source_photo",
      actor: { kind: "customer", id: ownerH, roles: [] },
    })

    const liveRow = (await service.retrieveAssetOrThrow(drill.asset.id)) as any
    const existenceRow: AssetExistenceRow = {
      id: liveRow.id,
      state: liveRow.state,
      staging_key: liveRow.staging_key,
      quarantine_key: liveRow.quarantine_key,
      object_key: liveRow.object_key,
      public_derivative_key: liveRow.public_derivative_key,
      intent_expires_at: liveRow.intent_expires_at,
    }
    const drillKeys = new Set(
      [existenceRow.staging_key, existenceRow.quarantine_key, existenceRow.object_key, existenceRow.public_derivative_key].filter(
        (key): key is string => typeof key === "string"
      )
    )
    const objectsFor = async () => {
      const [staging, quarantine] = await Promise.all([
        storage.list("staging", { prefix: COMMISSION_OBJECT_PREFIX, limit: 1000 }),
        storage.list("quarantine", { prefix: COMMISSION_OBJECT_PREFIX, limit: 1000 }),
      ])
      const only = (listed: { key: string; byteSize: number }[]): ListedObject[] =>
        listed.filter((object) => drillKeys.has(object.key))
      return { staging: only(staging), quarantine: only(quarantine) }
    }

    await check("the healthy pair agrees (positive control for the drill)", async () => {
      const report = planObjectReconciliation({ assets: [existenceRow], objects: await objectsFor(), now: new Date() })
      expect(report.safe, describeReport(report).join(" | "))
      expect(report.required_objects > 0, "the drill expected no objects")
    })

    await check("an object missing from the bucket is reported as dangling, not safe", async () => {
      const quarantineKey = existenceRow.object_key ?? existenceRow.quarantine_key
      expect(quarantineKey, "the drill asset has no live object key")
      const bytes = await storage.read("quarantine", quarantineKey as string, { maxBytes: 4096 })
      await storage.purge("quarantine", quarantineKey as string)
      try {
        const report = planObjectReconciliation({ assets: [existenceRow], objects: await objectsFor(), now: new Date() })
        expect(!report.safe, "a restored-into-empty bucket was reported safe")
        expect(report.dangling.length >= 1, "no dangling reference was reported")
        expect(report.bucket_empty_but_rows_expect_objects, "the empty-bucket flag is off")
        const removals = removalPlan(report).map((removal) => removal.key)
        expect(
          !removals.includes(liveRow.object_key ?? ""),
          "a live row's key appeared in the removal plan"
        )
      } finally {
        await storage.put("quarantine", quarantineKey as string, bytes, "image/png")
      }
    })

    /* ================================================================== *
     * Gate 8 — no signed URL reaches the log sink
     * ================================================================== */
    console.log("\ngate 8: signed URLs never reach the log sink")

    await check("the redactor strips a presigned URL, a bearer token, a secret and an email", async () => {
      const signedUrl =
        "https://acct.r2.cloudflarestorage.com/forma-upload-staging/v1/commissions/x.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAEXAMPLE&X-Amz-Signature=deadbeefcafe&X-Amz-Expires=900"
      const line = `upload ${signedUrl} authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig client_secret=abc123 email=someone@studio.example`
      const redacted = redactLogText(line)
      for (const forbidden of ["X-Amz-Signature", "deadbeefcafe", "eyJhbGciOiJIUzI1NiJ9", "abc123", "someone@studio.example"]) {
        expect(!redacted.includes(forbidden), `the redactor left ${forbidden} in the line`)
      }
    })

    await check("a real presigned URL minted by this run is not in the server log", async () => {
      const ownerI = `${OWNER_PREFIX}_${run}_i`
      const commissionI = await makeCommission(ownerI)
      const { result } = await createUploadIntentWorkflow(container).run({
        input: {
          commission_id: commissionI.id,
          actor: { kind: "customer", id: ownerI, roles: [] },
          request: {
            role: "source_photo",
            content_type: "image/png",
            display_filename: "log-probe.png",
            claimed_byte_size: 1024,
          },
          source_photo_consent: { consent_version: SOURCE_PHOTO_CONSENT.version },
        },
      } as any)
      const intent = (result as any).intent as { upload_url: string }
      const signature = new URL(intent.upload_url).searchParams.get("X-Amz-Signature")
      expect(signature, "the signed intent URL carries no X-Amz-Signature")

      const logPath = process.env.MEDUSA_VERIFY_LOG
      if (!logPath) {
        // The redaction is proven above; the sink scan needs a real log to read.
        console.log("  note no MEDUSA_VERIFY_LOG set — skipping the whole-file scan (the redactor check above stands)")
        return
      }
      expect(existsSync(logPath), `${logPath} does not exist`)
      const sink = readFileSync(logPath, "utf8")
      expect(sink.length > 0, `${logPath} is empty; the scan would be vacuous`)
      for (const forbidden of ["X-Amz-Signature", signature as string, "x-amz-meta-intent", "whsec_", "sk_test_"]) {
        expect(!sink.includes(forbidden), `the log sink contains ${forbidden}`)
      }
    })
  } finally {
    // Objects first, then rows: a leftover object is an orphan the next
    // `verify:object-existence` would report, and a leftover row is worse.
    for (const object of storedObjects) {
      try {
        await storage.purge(object.bucket, object.key)
      } catch {
        // Already gone (the erasure gate removed it deliberately).
      }
    }
    await purgeFixtures()
  }

  console.log(`\n${passes} passed, ${failures.length} failed`)
  if (failures.length > 0) {
    for (const failure of failures) console.log(`  - ${failure}`)
    throw new Error("verify:security-gates FAILED")
  }
  console.log("verify:security-gates OK")
}
