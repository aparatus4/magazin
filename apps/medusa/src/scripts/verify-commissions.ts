import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import {
  COMMISSION_TRANSITIONS,
  COMMISSION_TRANSITION_EDGES,
  COMMISSION_STATUSES,
  isCommissionTransitionAllowed,
} from "@forma/contracts/commission"

import { COMMISSIONS_MODULE } from "../modules/commissions"
import { COMMISSION_TRANSITION_GUARDS } from "../modules/commissions/service"
import { snapshotSha256 } from "../lib/commissions/snapshot"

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

  await check("proof asset intent → finalize → worker result → available", async () => {
    const nonce = Date.now()
    const intent = await service.createUploadIntent({
      commission_id: id,
      role: "proof",
      display_filename: "proof-render.webp",
      content_type: "image/webp",
      claimed_byte_size: 240_000,
      staging_key: `v1/commission/${owner}/p${nonce}/staged.webp`,
      quarantine_key: `v1/commission/${owner}/p${nonce}/quarantine.webp`,
      public_asset_id: `passet_verify_${nonce}`,
      intent_expires_at: new Date(Date.now() + 15 * 60 * 1000),
    })
    await service.claimAssetFinalize({
      asset_id: intent.id,
      commission_id: id,
      claimed_byte_size: 240_000,
    })
    const applied = await service.applyWorkerResult({
      asset_id: intent.id,
      outcome: "clean",
      byte_size: 240_000,
      sha256: "b".repeat(64),
      object_key: intent.quarantine_key,
      scanner_version: "verify",
    })
    if (applied.state !== "available") throw new Error(applied.state)
    return applied.id
  })

  const proofAssetId = (await (async () => {
    const rows = await knex("commission_asset")
      .select("id")
      .where({ commission_id: id, role: "proof" })
      .first()
    return rows?.id
  })()) as string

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

  await check("event trail is append-only with non-decreasing versions", async () => {
    const trail = await service.listCommissionEventsFor(id)
    const versions = trail.map((event: { aggregate_version: number }) => event.aggregate_version)
    for (let index = 1; index < versions.length; index += 1) {
      // Payment events record the current version without bumping it, so the
      // trail is non-decreasing; a status event must however always advance.
      if (versions[index] < versions[index - 1]) {
        throw new Error(`versions ${versions.join(",")}`)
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

  await check("fixtures removed", async () => {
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
