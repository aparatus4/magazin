import { randomBytes, randomUUID } from "node:crypto"

import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import { MeshAnalysisResultSchema, type MeshAnalysisResult } from "@forma/contracts/mesh-analysis"

import { signAnalysisResultRequest } from "../lib/quotes/result-auth"

/**
 * The parser's analysis-result sink, over real HTTP against the running Medusa
 * and Neon (PLAN §9.7 items 2571/2590).
 *
 * Why a live matrix and not only the unit spec: the signature covers the exact
 * request bytes, the route reads `req.rawBody` (which needs `preserveRawBody` on
 * the body-parser entry), and the nonce lives in Redis. None of those exist in a
 * unit test; a missing `preserveRawBody` reads as `RESULT_AUTH_MISSING` on every
 * signed request and a unit spec cannot see it.
 *
 * Start `pnpm --filter @forma/medusa dev`, then:
 *   pnpm --dir apps/medusa verify:quote-result-sink
 *
 * It builds one quote with two synthetic assets (no storage, no worker and no
 * upload are needed for the sink), drives every refusal and the write paths,
 * asserts the rows and the audit event, and deletes its fixtures.
 */

const BASE = "http://127.0.0.1:9000"
const PATH = "/internal/custom/quotes/analysis-results"
const OWNER_PREFIX = "cus_probe_quote_result"
const DIGEST = "b".repeat(64)
const JOB_ID = randomUUID()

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

export default async function verifyQuoteResultSink({ container }: ExecArgs) {
  // Without a listening server every case collapses into one misleading refusal.
  try {
    const health = await fetch(`${BASE}/health`)
    expect(health.ok, `Medusa answered ${health.status} on ${BASE}`)
  } catch {
    throw new Error(`no Medusa on ${BASE} — start pnpm --filter @forma/medusa dev first`)
  }

  const knex = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as any

  const raw = process.env.QUOTE_ANALYSIS_RESULT_KEYS
  expect(raw, "QUOTE_ANALYSIS_RESULT_KEYS is not set")
  const separator = raw.indexOf("=")
  const keyId = raw.slice(0, separator)
  const secret = raw.slice(separator + 1)
  expect(keyId && secret.length >= 32, "bad keyring")

  // A previous interrupted run leaves rows behind; this verifier owns one owner
  // prefix and clears it before and after, so a crash never poisons the next run.
  const purge = async () => {
    const rows = await knex("quote").select("id").whereLike("owner_customer_id", `${OWNER_PREFIX}%`)
    const ids = rows.map((row: { id: string }) => row.id)
    if (ids.length === 0) return
    await knex("quote_analysis").whereIn("quote_id", ids).del()
    await knex("quote_event").whereIn("quote_id", ids).del()
    await knex("quote_asset").whereIn("quote_id", ids).del()
    await knex("quote").whereIn("id", ids).del()
  }
  await purge()

  const versions = (process.env.QUOTE_PARSER_VERSIONS ?? "").split(",").map((v) => v.trim()).filter(Boolean)
  expect(versions.length > 0, "QUOTE_PARSER_VERSIONS is not set")
  const parserVersion = versions[0]!

  // --- fixtures ------------------------------------------------------------
  const owner = `${OWNER_PREFIX}_${Date.now()}`
  const quoteId = `quo_${randomUUID().replace(/-/g, "").slice(0, 26).toUpperCase()}`
  const now = new Date()

  await knex("quote").insert({
    id: quoteId,
    owner_customer_id: owner,
    status: "processing",
    process_key: "fdm",
    material_key: "pla",
    finish_key: "matte",
    quantity: 1,
    aggregate_version: 7,
    spec_revision: 2,
    currency_code: "ron",
  })

  // A live-revision index allows one model asset per (quote, revision, role), so
  // the "never queued" fixture lives at its own revision.
  const insertAsset = async (state: string, jobId: string | null, specRevision: number) => {
    const id = `qasset_${randomUUID().replace(/-/g, "").slice(0, 26).toUpperCase()}`
    await knex("quote_asset").insert({
      id,
      public_asset_id: randomUUID(),
      quote_id: quoteId,
      role: "model",
      spec_revision: specRevision,
      original_filename: "probe.stl",
      extension: "stl",
      declared_content_type: "model/stl",
      quarantine_key: `v1/quotes/${quoteId}/${randomUUID()}/${"a".repeat(22)}.stl`,
      claimed_byte_size: 684,
      byte_size: 684,
      sha256: DIGEST,
      state,
      analysis_job_id: jobId,
      parse_attempt_count: 1,
      virus_scan_state: "clean",
      finalized_at: now,
    })
    return id
  }

  const assetId = await insertAsset("processing", JOB_ID, 2)
  // A file that was never queued is not this route's to settle.
  const quarantinedId = await insertAsset("quarantined", null, 3)

  const document = (overrides: Partial<MeshAnalysisResult> & Record<string, unknown> = {}): MeshAnalysisResult =>
    MeshAnalysisResultSchema.parse({
      schema_version: 1,
      job_id: JOB_ID,
      asset_id: assetId,
      spec_revision: 2,
      input_sha256: DIGEST,
      parser_version: parserVersion,
      result: "review_required",
      unit: "mm",
      bounds_mm: { x: 20, y: 20, z: 20 },
      volume_mm3: 8000,
      vertex_count: 8,
      triangle_count: 12,
      component_count: 2,
      watertight: false,
      manifold: true,
      // Deliberately out of contract order: the sink stores the canonical order
      // and the board renders it, so a reordered document must not survive a
      // round trip (item 2574).
      reasons: ["multi_shell", "open_shell"],
      ...overrides,
    })

  const post = async (
    body: string,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; code: string | null; json: any }> => {
    const response = await fetch(`${BASE}${PATH}`, {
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
      signAnalysisResultRequest({
        keyId,
        secret: opts.secret ?? secret,
        body,
        now: opts.now ?? new Date(),
        nonce: opts.nonce,
      }),
    )

  // --- refusals ------------------------------------------------------------
  await check("an unsigned request is refused 401", async () => {
    const out = await post(JSON.stringify(document()))
    expect(out.status === 401 && out.code === "RESULT_AUTH_MISSING", `${out.status} ${out.code}`)
  })

  await check("a wrong secret is refused 401", async () => {
    const out = await signedPost(JSON.stringify(document()), { secret: "e".repeat(48) })
    expect(out.status === 401 && out.code === "RESULT_SIGNATURE_INVALID", `${out.status} ${out.code}`)
  })

  await check("an unknown key id is refused 401", async () => {
    const out = await post(
      JSON.stringify(document()),
      signAnalysisResultRequest({ keyId: "retired", secret, body: JSON.stringify(document()) }),
    )
    expect(out.status === 401 && out.code === "RESULT_KEY_UNKNOWN", `${out.status} ${out.code}`)
  })

  await check("a stale timestamp is refused 401", async () => {
    const out = await signedPost(JSON.stringify(document()), {
      now: new Date(Date.now() - 6 * 60 * 1000),
    })
    expect(out.status === 401 && out.code === "RESULT_TIMESTAMP_INVALID", `${out.status} ${out.code}`)
  })

  await check("a signed but malformed body is refused 400", async () => {
    const out = await signedPost(JSON.stringify({ hello: "world" }))
    expect(out.status === 400 && out.code === "INVALID_RESULT", `${out.status} ${out.code}`)
  })

  await check("a signed body with an extra field is refused 400", async () => {
    const out = await signedPost(JSON.stringify({ ...document(), object_key: "v1/leak" }))
    expect(out.status === 400 && out.code === "INVALID_RESULT", `${out.status} ${out.code}`)
  })

  await check("a parser version this deployment does not ship is refused 409", async () => {
    const out = await signedPost(JSON.stringify(document({ parser_version: "9.9.9" })))
    expect(out.status === 409 && out.code === "PARSER_VERSION_UNSUPPORTED", `${out.status} ${out.code}`)
  })

  await check("a signed result for an unknown asset is a uniform 404", async () => {
    const out = await signedPost(JSON.stringify(document({ asset_id: `qasset_missing_${Date.now()}` })))
    expect(out.status === 404 && out.code === "ASSET_NOT_FOUND", `${out.status} ${out.code}`)
  })

  await check("a result for an asset that is not processing is refused 409", async () => {
    const out = await signedPost(
      JSON.stringify(document({ asset_id: quarantinedId, job_id: randomUUID() })),
    )
    expect(out.status === 409 && out.code === "ASSET_NOT_PROCESSING", `${out.status} ${out.code}`)
  })

  await check("a result naming another job for the row is refused STALE_JOB", async () => {
    const out = await signedPost(JSON.stringify(document({ job_id: randomUUID() })))
    expect(out.status === 409 && out.code === "STALE_JOB", `${out.status} ${out.code}`)
  })

  await check("a result for a stale revision is refused 409", async () => {
    const out = await signedPost(JSON.stringify(document({ spec_revision: 1 })))
    expect(out.status === 409 && out.code === "STALE_SPEC_REVISION", `${out.status} ${out.code}`)
  })

  await check("a digest finalize did not measure is refused 409", async () => {
    const out = await signedPost(JSON.stringify(document({ input_sha256: "f".repeat(64) })))
    expect(out.status === 409 && out.code === "CHECKSUM_MISMATCH", `${out.status} ${out.code}`)
  })

  await check("an oversized body is refused 413 by the parser", async () => {
    const padding = "x".repeat(70 * 1024)
    const out = await signedPost(JSON.stringify({ padding }))
    expect(out.status === 413, `${out.status} ${out.code}`)
  })

  // --- the write -----------------------------------------------------------
  const cleanBody = JSON.stringify(document())

  await check("a signed review-required result settles the asset and moves the quote", async () => {
    const out = await signedPost(cleanBody)
    expect(out.status === 200, `${out.status} ${out.code} ${JSON.stringify(out.json)}`)
    expect(out.json.replayed === false, "replayed")
    expect(out.json.priced === false, "an unapproved price list produced a price")
    expect(out.json.status === "review_required", `status ${out.json.status}`)

    const asset = await knex("quote_asset").select("state").where({ id: assetId }).first()
    expect(asset.state === "accepted", `asset ${asset.state}`)

    const quote = await knex("quote").select("status", "aggregate_version", "total_minor").where({ id: quoteId }).first()
    expect(quote.status === "review_required", `quote ${quote.status}`)
    expect(quote.aggregate_version === 8, `version ${quote.aggregate_version}`)
    expect(quote.total_minor === null, `a price appeared: ${quote.total_minor}`)

    const analyses = await knex("quote_analysis").select("*").where({ quote_id: quoteId })
    expect(analyses.length === 1, `${analyses.length} analysis row(s)`)
    const row = analyses[0]
    expect(row.analysis_state === "review_required", row.analysis_state)
    expect(row.triangle_count === 12, `triangles ${row.triangle_count}`)
    expect(row.bounds_x_mm === 20, `bounds ${row.bounds_x_mm}`)
    expect(row.parser_version === parserVersion, `parser ${row.parser_version}`)
    expect(row.input_sha256 === DIGEST, "digest not stored")
    expect(
      JSON.stringify(row.review_reasons) === JSON.stringify(["open_shell", "multi_shell"]),
      `reasons ${JSON.stringify(row.review_reasons)}`,
    )
  })

  await check("the audit trail records the worker, once", async () => {
    const events = await knex("quote_event")
      .select("event_type", "actor_type", "actor_id")
      .where({ quote_id: quoteId, event_type: "analysis:review_required" })
    expect(events.length === 1, `${events.length} event(s)`)
    expect(events[0].actor_type === "worker" && events[0].actor_id === "private-media-worker", "actor")
  })

  await check("a fresh nonce for the same job is an idempotent 200 replay", async () => {
    const out = await signedPost(cleanBody)
    expect(out.status === 200 && out.json.replayed === true, `${out.status} ${JSON.stringify(out.json)}`)
    const analyses = await knex("quote_analysis").select("id").where({ quote_id: quoteId })
    expect(analyses.length === 1, `${analyses.length} analysis row(s) after the replay`)
    const events = await knex("quote_event")
      .select("id")
      .where({ quote_id: quoteId, event_type: "analysis:review_required" })
    expect(events.length === 1, `${events.length} event(s) after the replay`)
  })

  await check("the same signature replayed is refused 409 RESULT_REPLAYED", async () => {
    // A fresh nonce per run: a fixed one is still in the replay store from the
    // previous run, and the first send would be refused as a replay.
    const body = JSON.stringify(document({ asset_id: quarantinedId, job_id: randomUUID() }))
    const headers = signAnalysisResultRequest({
      keyId,
      secret,
      body,
      nonce: randomBytes(16).toString("hex"),
    })
    const first = await post(body, headers)
    // The second send must be refused for the nonce, whatever the first decided.
    expect(first.status !== 409 || first.code !== "RESULT_REPLAYED", `first ${first.status}`)
    const second = await post(body, headers)
    expect(second.status === 409 && second.code === "RESULT_REPLAYED", `${second.status} ${second.code}`)
  })

  await check("the same job with different evidence is refused ANALYSIS_RESULT_CONFLICT", async () => {
    const out = await signedPost(
      JSON.stringify(document({ input_sha256: "a".repeat(64), triangle_count: 13 })),
    )
    expect(out.status === 409 && out.code === "ANALYSIS_RESULT_CONFLICT", `${out.status} ${out.code}`)
  })

  // --- cleanup -------------------------------------------------------------
  await check("fixtures removed", async () => {
    await purge()
    const left = await knex("quote").select("id").whereLike("owner_customer_id", `${OWNER_PREFIX}%`)
    expect(left.length === 0, `${left.length} row(s) left`)
  })

  console.log(`\n${passes} passed, ${failures.length} failed`)
  if (failures.length > 0) {
    for (const failure of failures) console.error(`FAIL ${failure}`)
    throw new Error(`verify:quote-result-sink found ${failures.length} problem(s)`)
  }
  console.log("verify:quote-result-sink OK")
}
