import { randomBytes, randomUUID } from "node:crypto"

import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import {
  MEDIA_RESULT_PATH,
  MediaResultSchema,
  type MediaResult,
} from "@forma/contracts/commission"

import { signResultRequest } from "../lib/media/result-auth"
import { COMMISSIONS_MODULE } from "../modules/commissions"

/**
 * The worker result sink, over real HTTP against the running Medusa and Neon
 * (PLAN §9.6 item 2330, §8.7.3 E9).
 *
 * Why a live matrix and not only the unit specs: the signature covers the exact
 * request bytes, the route reads `req.rawBody`, and the nonce lives in Redis.
 * None of those exist in a unit test — `preserveRawBody` was missing from the
 * body-parser config at first and every signed request answered
 * `RESULT_AUTH_MISSING` until this matrix was run.
 *
 * Start `pnpm --filter @forma/medusa dev`, then:
 *   pnpm --dir apps/medusa verify:media-result-sink
 *
 * It creates one commission with two synthetic asset rows (no storage, no worker
 * and no upload is needed for the sink itself), drives every refusal and the two
 * write paths, asserts the audit rows, and deletes its fixtures.
 */

const BASE = "http://127.0.0.1:9000"
const OWNER_PREFIX = "cus_probe_media_result"
const DIGEST = "c".repeat(64)

let passes = 0
const failures: string[] = []

async function check(name: string, fn: () => Promise<void>) {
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

export default async function verifyMediaResultSink({ container }: ExecArgs) {
  // Without a listening server every case collapses into one misleading refusal.
  try {
    const health = await fetch(`${BASE}/health`)
    expect(health.ok, `Medusa answered ${health.status} on ${BASE}`)
  } catch {
    throw new Error(`no Medusa on ${BASE} — start pnpm --filter @forma/medusa dev first`)
  }

  const service = container.resolve(COMMISSIONS_MODULE) as any
  const knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any

  const raw = process.env.MEDIA_RESULT_KEYS
  expect(raw, "MEDIA_RESULT_KEYS is not set")
  const separator = raw.indexOf("=")
  const keyId = raw.slice(0, separator)
  const secret = raw.slice(separator + 1)
  expect(keyId && secret.length >= 32, "bad keyring")

  // --- fixture -------------------------------------------------------------
  const owner = `${OWNER_PREFIX}_${Date.now()}`
  const customer = { kind: "customer" as const, id: owner, roles: [] as any[] }
  const commission = await service.createCommission({
    owner_customer_id: owner,
    subject_type: "person",
    style_key: "classical",
    size_key: "24cm",
    finish_key: "sandstone",
    consent_version: "probe-v1",
    actor: customer,
  })

  const now = new Date()
  const insertAsset = async (role: "source_photo" | "proof") => {
    const id = `asset_${role}_${randomUUID()}`
    const publicAssetId = randomUUID()
    const quarantineKey = `v1/commissions/${commission.id}/${publicAssetId}/${"a".repeat(22)}.png`
    await knex("commission_asset").insert({
      id,
      public_asset_id: publicAssetId,
      role,
      quarantine_key: quarantineKey,
      display_filename: "probe.png",
      content_type: "image/png",
      claimed_byte_size: 12345,
      byte_size: 12345,
      sha256: DIGEST,
      state: "processing",
      virus_scan_state: "pending",
      commission_id: commission.id,
      finalized_at: now,
    })
    return { id, publicAssetId, quarantineKey }
  }

  const source = await insertAsset("source_photo")
  const proof = await insertAsset("proof")

  const document = (overrides: Record<string, unknown>): MediaResult =>
    MediaResultSchema.parse({
      schema_version: 1,
      result: "normalized",
      job_id: randomUUID(),
      asset_id: source.id,
      kind: "source_photo",
      input_sha256: DIGEST,
      normalizer_version: "1.0.0",
      scan: "clean",
      source: { format: "png", width: 800, height: 600, bytes: 12345 },
      preview: { format: "webp", width: 800, height: 600, bytes: 4321, sha256: "d".repeat(64) },
      preview_key: null,
      exif_stripped: true,
      normalized_at: now.toISOString(),
      ...overrides,
    })

  const post = async (
    body: string,
    headers: Record<string, string> = {}
  ): Promise<{ status: number; code: string | null; json: any }> => {
    const response = await fetch(`${BASE}${MEDIA_RESULT_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    })
    const text = await response.text()
    let json: any = null
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }
    return { status: response.status, code: json?.code ?? null, json }
  }

  const signedPost = (body: string, opts: { now?: Date; secret?: string; nonce?: string } = {}) =>
    post(
      body,
      signResultRequest({
        keyId,
        secret: opts.secret ?? secret,
        body,
        now: opts.now ?? new Date(),
        nonce: opts.nonce,
      })
    )

  // --- refusals ------------------------------------------------------------
  await check("an unsigned request is refused 401", async () => {
    const out = await post(JSON.stringify(document({})))
    expect(out.status === 401 && out.code === "RESULT_AUTH_MISSING", `${out.status} ${out.code}`)
  })

  await check("a wrong secret is refused 401", async () => {
    const out = await signedPost(JSON.stringify(document({})), { secret: "e".repeat(48) })
    expect(out.status === 401 && out.code === "RESULT_SIGNATURE_INVALID", `${out.status} ${out.code}`)
  })

  await check("a stale timestamp is refused 401", async () => {
    const out = await signedPost(JSON.stringify(document({})), {
      now: new Date(Date.now() - 6 * 60 * 1000),
    })
    expect(out.status === 401 && out.code === "RESULT_TIMESTAMP_INVALID", `${out.status} ${out.code}`)
  })

  await check("a signed but malformed body is refused 400", async () => {
    const out = await signedPost(JSON.stringify({ hello: "world" }))
    expect(out.status === 400 && out.code === "INVALID_RESULT", `${out.status} ${out.code}`)
  })

  await check("a signed result for an unknown asset is a uniform 404", async () => {
    const out = await signedPost(JSON.stringify(document({ asset_id: `asset_missing_${Date.now()}` })))
    expect(out.status === 404 && out.code === "ASSET_NOT_FOUND", `${out.status} ${out.code}`)
  })

  await check("a result for another role is a 409 conflict", async () => {
    const out = await signedPost(JSON.stringify(document({ kind: "proof" })))
    expect(out.status === 409 && out.code === "WORKER_RESULT_CONFLICT", `${out.status} ${out.code}`)
  })

  await check("a digest that finalize did not measure is a 409", async () => {
    const out = await signedPost(JSON.stringify(document({ input_sha256: "f".repeat(64) })))
    expect(out.status === 409 && out.code === "WORKER_RESULT_HASH_MISMATCH", `${out.status} ${out.code}`)
  })

  // --- the write -----------------------------------------------------------
  const cleanBody = JSON.stringify(document({}))

  await check("a signed clean result makes the asset available", async () => {
    const out = await signedPost(cleanBody)
    expect(out.status === 200, `${out.status} ${out.code}`)
    expect(out.json.asset_id === source.id, `asset ${out.json.asset_id}`)
    expect(out.json.state === "available", `state ${out.json.state}`)
    expect(out.json.outcome === "normalized", `outcome ${out.json.outcome}`)
    expect(out.json.replayed === false, "replayed")

    const row = await knex("commission_asset")
      .select("state", "object_key", "public_derivative_key", "byte_size", "virus_scan_state")
      .where({ id: source.id })
      .first()
    expect(row.state === "available", `row ${row.state}`)
    // The accepted key is the row's own quarantine key, never one from the body.
    expect(row.object_key === source.quarantineKey, "object_key is not the quarantine key")
    expect(row.virus_scan_state === "clean", row.virus_scan_state)
  })

  await check("the same signature replayed is refused 409 RESULT_REPLAYED", async () => {
    // A fresh nonce per run: a fixed one is still in the replay store from the
    // previous run, and the first send would be refused as a replay.
    const headers = signResultRequest({
      keyId,
      secret,
      body: cleanBody,
      nonce: randomBytes(16).toString("hex"),
    })
    const first = await post(cleanBody, headers)
    expect(first.status === 200 && first.json.replayed === true, `first ${first.status}`)
    const second = await post(cleanBody, headers)
    expect(second.status === 409 && second.code === "RESULT_REPLAYED", `${second.status} ${second.code}`)
  })

  await check("a fresh nonce for the same result is an idempotent 200 replay", async () => {
    const out = await signedPost(cleanBody)
    expect(out.status === 200 && out.json.replayed === true, `${out.status} ${JSON.stringify(out.json)}`)
  })

  await check("a rejected result settles a proof asset as rejected", async () => {
    const body = JSON.stringify(
      MediaResultSchema.parse({
        schema_version: 1,
        result: "rejected",
        job_id: randomUUID(),
        asset_id: proof.id,
        kind: "proof",
        input_sha256: DIGEST,
        reason: "E_INFECTED",
        retryable: false,
        normalizer_version: "1.0.0",
        rejected_at: now.toISOString(),
      })
    )
    const out = await signedPost(body)
    expect(out.status === 200, `${out.status} ${out.code}`)
    expect(out.json.state === "rejected", `state ${out.json.state}`)
    expect(out.json.outcome === "rejected", `outcome ${out.json.outcome}`)

    const row = await knex("commission_asset")
      .select("state", "virus_scan_state", "object_key")
      .where({ id: proof.id })
      .first()
    expect(row.state === "rejected" && row.virus_scan_state === "infected", JSON.stringify(row))
    expect(row.object_key === null, "a rejected asset got a key")
  })

  await check("the audit trail records the worker, once per decision", async () => {
    const events = await knex("commission_event")
      .select("event_type", "actor_type", "actor_id", "private_note")
      .where({ commission_id: commission.id })
    const clean = events.filter((e: any) => e.event_type === "asset_scan_clean")
    const rejected = events.filter((e: any) => e.event_type === "asset_scan_rejected")
    expect(clean.length === 1, `${clean.length} clean event(s)`)
    expect(rejected.length === 1, `${rejected.length} rejected event(s)`)
    expect(clean[0].actor_type === "worker" && clean[0].actor_id === "private-media-worker", "actor")
    expect(!String(clean[0].private_note).includes(source.quarantineKey), "the event names a key")
  })

  // --- cleanup -------------------------------------------------------------
  await check("fixtures removed", async () => {
    await knex("customer_customer_commissions_commission").where({ commission_id: commission.id }).del()
    await knex("commission_event").where({ commission_id: commission.id }).del()
    await knex("commission_asset").where({ commission_id: commission.id }).del()
    await knex("commission").where({ id: commission.id }).del()
    const left = await knex("commission").select("id").whereLike("owner_customer_id", `${OWNER_PREFIX}%`)
    expect(left.length === 0, `${left.length} row(s) left`)
  })

  console.log(`\n${passes} passed, ${failures.length} failed`)
  if (failures.length > 0) {
    for (const failure of failures) console.error(`FAIL ${failure}`)
    throw new Error(`verify:media-result-sink found ${failures.length} problem(s)`)
  }
  console.log("verify:media-result-sink OK")
}
