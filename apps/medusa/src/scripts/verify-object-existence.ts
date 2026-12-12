import { ExecArgs } from "@medusajs/framework/types"

import type { CommissionAssetRow } from "../modules/commissions/service"
import type { QuoteAssetRow } from "../modules/quotes/service"
import { resolveCommissions } from "../lib/commissions/container"
import { resolveQuotes } from "../lib/quotes/container"
import { resolveMediaStorage } from "../lib/media"
import type { MediaStorage } from "../lib/media/storage"
import {
  COMMISSION_OBJECT_PREFIX,
  QUOTE_OBJECT_PREFIX,
  QUOTE_REQUIREMENTS,
  describeReport,
  keyFingerprint,
  planObjectReconciliation,
  removalPlan,
  type AssetExistenceRow,
  type ListedObject,
  type ObjectExistenceReport,
} from "../lib/media/object-existence"
import { createMemoryMediaStorage } from "../lib/media/testing"

/* eslint-disable no-console */

/**
 * One row of either module, in the shape the plan reads. Quote rows carry no
 * preview and no published derivative (`v1/quotes/` has one model file per
 * asset), so those fields are null and the plan's fallback chain simply skips.
 */
function toAssetRow(
  row: CommissionAssetRow | QuoteAssetRow
): AssetExistenceRow {
  const extended = row as CommissionAssetRow & {
    object_key?: string | null
    preview_key?: string | null
    public_derivative_key?: string | null
  }
  return {
    id: row.id,
    state: row.state,
    staging_key: row.staging_key,
    quarantine_key: row.quarantine_key,
    object_key: extended.object_key ?? null,
    preview_key: extended.preview_key ?? null,
    public_derivative_key: extended.public_derivative_key ?? null,
    intent_expires_at: row.intent_expires_at,
  }
}

/**
 * `pnpm --dir apps/medusa verify:object-existence [check|--apply]`
 *
 * The database and the private bucket disagree in two directions, and this is
 * the only thing that looks at both (§9.6 item 2357, §8.7.3 K / F-20):
 *
 * - a live row naming an object that is not there (a restore into an empty or
 *   rolled-back bucket — §8.7.5 criterion 10);
 * - an object no live row names (a tombstone whose bytes survived, or a sweep
 *   that removed the row and not the object: an erasure failure).
 *
 * It is the gate that runs **before** a Postgres restore is reopened to
 * traffic, so its default mode is read-only and it exits non-zero when the pair
 * is not safe. `--apply` removes only orphans and stale staging copies and then
 * re-checks; an object a live row names is never deleted by this script.
 *
 * Two halves, deliberately:
 *
 * 1. **Fixtures** — the pure plan is driven through the real `MediaStorage`
 *    interface with the in-memory bucket, so the decisions are proven with no
 *    database and no network. This half always runs.
 * 2. **Live** — the same plan against Postgres and R2. It is skipped, loudly,
 *    while the private buckets are placeholders (`R2_PRIVATE_ENDPOINT`
 *    `replace_me…`), because a reconciler that quietly passes against an
 *    unconfigured bucket would be worse than one that says it cannot see.
 *
 * Log hygiene: a report, a failure detail and a summary line carry a key's
 * SHA-256 prefix, never the key itself (§8.7.3 J).
 */

const PAGE_SIZE = 500
const LIST_LIMIT = 5000
const PRINT_LIMIT = 20

type LiveStorage = { storage: MediaStorage; problem: null } | { storage: null; problem: string }

export default async function verifyObjectExistence({ container, args }: ExecArgs) {
  const flags = new Set(
    (args ?? [])
      .filter((arg) => arg.startsWith("--") || arg === "apply")
      .map((arg) => arg.replace(/^--/, ""))
  )
  const apply = flags.has("apply") || /^(1|true)$/i.test(process.env.OBJECT_EXISTENCE_APPLY ?? "")
  const restoreGate = flags.has("restore")

  if (apply && restoreGate) {
    throw new Error("--restore is a read-only gate; run --apply, then re-run --restore")
  }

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
  const check = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn()
      pass(name)
    } catch (error) {
      fail(name, (error as Error).message.split("\n")[0])
    }
  }

  const now = new Date("2026-12-02T12:00:00.000Z")
  const base = (overrides: Partial<AssetExistenceRow> & { id: string }): AssetExistenceRow => ({
    state: "available",
    staging_key: null,
    quarantine_key: null,
    object_key: null,
    public_derivative_key: null,
    intent_expires_at: null,
    ...overrides,
  })

  const keyFor = (name: string) =>
    `${COMMISSION_OBJECT_PREFIX}cus_verify/${name}/${name.replace(/[^a-z0-9]/gi, "")}.png`

  /* ------------------------------------------------------------------ *
   * Fixtures: the plan, driven through the in-memory bucket
   * ------------------------------------------------------------------ */

  const memory = createMemoryMediaStorage()

  const planWith = async (
    assets: AssetExistenceRow[]
  ): Promise<ObjectExistenceReport> => {
    const [staging, quarantine] = await Promise.all([
      memory.list("staging", { prefix: COMMISSION_OBJECT_PREFIX }),
      memory.list("quarantine", { prefix: COMMISSION_OBJECT_PREFIX }),
    ])
    return planObjectReconciliation({
      assets,
      objects: { staging, quarantine } as Record<"staging" | "quarantine", ListedObject[]>,
      now,
    })
  }

  /** Each fixture seeds exactly the objects it needs and leaves the bucket as it found it. */
  const withObjects = async (
    objects: { bucket: "staging" | "quarantine"; key: string; bytes?: number }[],
    fn: () => Promise<void>
  ) => {
    for (const object of objects) {
      await memory.put(object.bucket, object.key, Buffer.alloc(object.bytes ?? 8), "image/png")
    }
    try {
      await fn()
    } finally {
      for (const object of objects) await memory.remove(object.bucket, object.key)
    }
  }

  await check("a healthy pair (uploaded staging copy, available quarantined object) is safe", async () => {
    await withObjects(
      [
        { bucket: "staging", key: keyFor("staged"), bytes: 16 },
        { bucket: "quarantine", key: keyFor("quarantined"), bytes: 32 },
      ],
      async () => {
        const report = await planWith([
          base({ id: "asset_uploading", state: "uploaded", staging_key: keyFor("staged") }),
          base({
            id: "asset_live",
            object_key: keyFor("quarantined"),
            quarantine_key: keyFor("quarantined"),
          }),
        ])
        if (!report.safe) throw new Error(describeReport(report).join(" | "))
        if (report.dangling.length || report.orphans.length || report.uncleared_tombstones.length) {
          throw new Error(describeReport(report).join(" | "))
        }
        if (report.required_objects !== 2) throw new Error(`required ${report.required_objects}`)
      }
    )
  })

  await check("a missing quarantined object is a dangling reference, not a pass", async () => {
    const report = await planWith([
      base({ id: "asset_gone", object_key: keyFor("nowhere"), quarantine_key: keyFor("nowhere") }),
    ])
    if (report.safe) throw new Error("reported safe")
    if (report.dangling.length !== 1) throw new Error(`dangling ${report.dangling.length}`)
    if (report.dangling[0].field !== "object_key") throw new Error(report.dangling[0].field)
    if (report.orphans.length !== 0) throw new Error(`orphans ${report.orphans.length}`)
  })

  await check("a restore into an empty bucket is flagged as such", async () => {
    const report = planObjectReconciliation({
      assets: [
        base({ id: "asset_one", object_key: keyFor("one"), quarantine_key: keyFor("one") }),
        base({ id: "asset_two", object_key: keyFor("two"), quarantine_key: keyFor("two") }),
      ],
      objects: { staging: [], quarantine: [] },
      now,
    })
    if (!report.bucket_empty_but_rows_expect_objects) throw new Error("the empty-bucket flag is off")
    if (report.dangling.length !== 2) throw new Error(`dangling ${report.dangling.length}`)
    if (report.safe) throw new Error("reported safe")
  })

  await check("a tombstone whose bytes survived is an orphan with a removal planned", async () => {
    const ghost = keyFor("ghost")
    await withObjects([{ bucket: "quarantine", key: ghost }], async () => {
      const report = await planWith([base({ id: "asset_deleted", state: "deleted" })])
      if (report.safe) throw new Error("reported safe")
      if (report.orphans.length !== 1) throw new Error(`orphans ${report.orphans.length}`)
      if (report.orphans[0].fingerprint !== keyFingerprint(ghost)) {
        throw new Error("the surviving object was not the one reported")
      }
      const removals = removalPlan(report)
      if (!removals.some((entry) => entry.bucket === "quarantine" && entry.key === ghost)) {
        throw new Error("no removal planned for the orphan")
      }
    })
  })

  await check("an object under another module's prefix is neither orphaned nor removed", async () => {
    const foreign = "v1/quotes/cus_verify/model/model.stl"
    await withObjects([{ bucket: "quarantine", key: foreign }], async () => {
      const report = await planWith([])
      if (report.orphans.length !== 0) throw new Error(`orphans ${report.orphans.length}`)
      if (removalPlan(report).some((entry) => entry.key.startsWith("v1/quotes/"))) {
        throw new Error("a foreign module's object reached the removal plan")
      }
    })
  })

  await check("a finalized asset's leftover staging copy is stale, not corruption", async () => {
    await withObjects(
      [
        { bucket: "staging", key: keyFor("staged") },
        { bucket: "quarantine", key: keyFor("quarantined") },
      ],
      async () => {
        const report = await planWith([
          base({
            id: "asset_finalized",
            state: "available",
            staging_key: keyFor("staged"),
            object_key: keyFor("quarantined"),
            quarantine_key: keyFor("quarantined"),
          }),
        ])
        if (!report.safe) throw new Error("a stale staging copy made the pair unsafe")
        if (report.stale_staging.length !== 1) throw new Error(`stale ${report.stale_staging.length}`)
        if (report.stale_staging[0].reason !== "finalized") {
          throw new Error(report.stale_staging[0].reason)
        }
        if (
          !removalPlan(report).some(
            (entry) => entry.fingerprint === report.stale_staging[0].fingerprint
          )
        ) {
          throw new Error("no removal planned for the stale copy")
        }
      }
    )
  })

  await check("an in-flight upload past its expiry is stale; an unexpired one is left alone", async () => {
    await withObjects([{ bucket: "staging", key: keyFor("staged") }], async () => {
      const fresh = await planWith([
        base({
          id: "asset_intent_live",
          state: "intent",
          staging_key: keyFor("staged"),
          intent_expires_at: new Date(now.getTime() + 60_000),
        }),
      ])
      if (fresh.stale_staging.length !== 0) throw new Error(`fresh ${fresh.stale_staging.length}`)

      const expired = await planWith([
        base({
          id: "asset_intent_dead",
          state: "intent",
          staging_key: keyFor("staged"),
          intent_expires_at: new Date(now.getTime() - 60_000),
        }),
      ])
      if (expired.stale_staging.length !== 1) {
        throw new Error(`expired ${expired.stale_staging.length}`)
      }
      if (expired.stale_staging[0].reason !== "intent_expired") {
        throw new Error(expired.stale_staging[0].reason)
      }
      if (!expired.safe) throw new Error("an expired intent made the pair unsafe")
    })
  })

  await check("a deleted row that still carries a key is an uncleared tombstone", async () => {
    const report = await planWith([
      base({ id: "asset_leaky", state: "deleted", object_key: keyFor("quarantined") }),
    ])
    if (report.uncleared_tombstones.length !== 1) {
      throw new Error(`uncleared ${report.uncleared_tombstones.length}`)
    }
    if (report.uncleared_tombstones[0].field !== "object_key") {
      throw new Error(report.uncleared_tombstones[0].field)
    }
    if (report.safe) throw new Error("reported safe")
  })

  await check("an expired row's leftover bytes are orphans, not live references", async () => {
    const leftover = keyFor("leftover")
    await withObjects([{ bucket: "quarantine", key: leftover }], async () => {
      const report = await planWith([
        base({ id: "asset_expired", state: "expired", object_key: leftover }),
      ])
      if (report.dangling.length !== 0) throw new Error(`dangling ${report.dangling.length}`)
      if (!report.orphans.some((entry) => entry.fingerprint === keyFingerprint(leftover))) {
        throw new Error("leftover bytes were treated as referenced")
      }
    })
  })

  await check("applying the plan removes exactly the orphans and stale copies", async () => {
    const stale = keyFor("expired-intent")
    const keep = keyFor("keep")
    const assets = [
      base({
        id: "asset_available",
        state: "available",
        object_key: keep,
        quarantine_key: keep,
        staging_key: stale,
        intent_expires_at: new Date(now.getTime() - 60_000),
      }),
    ]
    await withObjects(
      [
        { bucket: "staging", key: stale, bytes: 4 },
        { bucket: "quarantine", key: keep, bytes: 12 },
      ],
      async () => {
        const before = await planWith(assets)
        const removals = removalPlan(before)
        if (removals.length !== 1) throw new Error(`removals ${removals.length}`)
        if (removals[0].key !== stale) throw new Error("the wrong object was planned for removal")

        for (const removal of removals) await memory.remove(removal.bucket, removal.key)

        const after = await planWith(assets)
        if (after.stale_staging.length !== 0) throw new Error("the stale copy survived")
        // The object a live row names must still be there.
        if (after.dangling.length !== 0) throw new Error("a referenced object was removed")
        if (!after.safe) throw new Error(describeReport(after).join(" | "))
      }
    )
  })

  await check("a report never exposes a raw object key", async () => {
    const report = await planWith([
      base({ id: "asset_missing", object_key: keyFor("nowhere") }),
    ])
    const text = describeReport(report).join("\n")
    if (text.includes(keyFor("nowhere"))) throw new Error("a key leaked into the report")
    if (!text.includes(report.dangling[0].fingerprint)) throw new Error("no fingerprint in the report")
  })

  await check("a truncated listing cannot certify safety", async () => {
    const report = planObjectReconciliation({
      assets: [base({ id: "asset_ok", object_key: keyFor("quarantined") })],
      objects: { staging: [], quarantine: [{ key: keyFor("quarantined"), byteSize: 1 }] },
      now,
      truncated: true,
    })
    if (report.safe) throw new Error("a truncated listing reported safe")
  })

  memory.reset()

  /* ------------------------------------------------------------------ *
   * Live: Postgres vs the private buckets
   * ------------------------------------------------------------------ */

  const live: LiveStorage = (() => {
    try {
      return { storage: resolveMediaStorage(container), problem: null }
    } catch (error) {
      return { storage: null, problem: (error as Error).message.split("\n")[0] }
    }
  })()

  if (!live.storage) {
    console.log(
      `\nSKIP live reconciliation: private storage is not configured (${live.problem ?? "unknown"}).`
    )
    console.log(
      "The bucket half of item 2357 stays unproven until R2_PRIVATE_ENDPOINT and both private buckets are real."
    )
  } else {
    const commissions = resolveCommissions(container)
    const quotes = resolveQuotes(container)

    const readCommissionRows = async (): Promise<CommissionAssetRow[]> => {
      const rows: CommissionAssetRow[] = []
      let after: string | undefined
      for (;;) {
        const page = await commissions.listAssetsForReconciliation({ take: PAGE_SIZE, after_id: after })
        rows.push(...page)
        if (page.length < PAGE_SIZE) break
        after = page[page.length - 1].id
      }
      return rows
    }

    const readQuoteRows = async (): Promise<QuoteAssetRow[]> => {
      const rows: QuoteAssetRow[] = []
      let after: string | undefined
      for (;;) {
        const page = await quotes.listAssetsForReconciliation({ take: PAGE_SIZE, after_id: after })
        rows.push(...page)
        if (page.length < PAGE_SIZE) break
        after = page[page.length - 1].id
      }
      return rows
    }

    /**
     * The two modules share the buckets and nothing else. Quote models
     * (`v1/quotes/…`) were outside this scan until the audit found it: the gate
     * could report "the database and the private buckets agree" after a restore
     * had lost every customer model, because it only ever read `commission_asset`
     * under the commission prefix.
     */
    const modules = async () => [
      {
        name: "commissions",
        prefix: COMMISSION_OBJECT_PREFIX,
        requirements: undefined,
        assets: (await readCommissionRows()).map(toAssetRow),
      },
      {
        name: "quotes",
        prefix: QUOTE_OBJECT_PREFIX,
        requirements: QUOTE_REQUIREMENTS,
        assets: (await readQuoteRows()).map(toAssetRow),
      },
    ]

    const planModule = async (module: {
      name: string
      prefix: string
      requirements: typeof QUOTE_REQUIREMENTS | undefined
      assets: AssetExistenceRow[]
    }): Promise<{ name: string; report: ObjectExistenceReport }> => {
      const [staging, quarantine] = await Promise.all([
        live.storage!.list("staging", { prefix: module.prefix, limit: LIST_LIMIT }),
        live.storage!.list("quarantine", { prefix: module.prefix, limit: LIST_LIMIT }),
      ])
      const report = planObjectReconciliation({
        assets: module.assets,
        objects: { staging, quarantine },
        now: new Date(),
        prefix: module.prefix,
        requirements: module.requirements,
        truncated: staging.length >= LIST_LIMIT || quarantine.length >= LIST_LIMIT,
      })
      return { name: module.name, report }
    }

    const planLive = async () => {
      const planned: { name: string; report: ObjectExistenceReport }[] = []
      for (const module of await modules()) planned.push(await planModule(module))
      return planned
    }

    /**
     * Every key a live row names *right now*.
     *
     * `--apply` used to delete from a listing snapshot, so an object written
     * between the listing and the purge (a worker's preview, a publish) was
     * classified as an orphan and removed — and the row that named it then
     * pointed at deleted bytes. Re-reading the rows before each delete is the
     * cheap half of the invariant "an object a live row names is never deleted".
     */
    const referencedNow = async (): Promise<Set<string>> => {
      const erased = new Set(["deleted", "expired", "abandoned"])
      const referenced = new Set<string>()
      const merged = [...(await readCommissionRows()), ...(await readQuoteRows())].map(toAssetRow)
      for (const row of merged) {
        if (erased.has(row.state)) continue
        for (const [bucket, key] of [
          ["staging", row.staging_key],
          ["quarantine", row.quarantine_key],
          ["quarantine", row.object_key],
          ["quarantine", row.preview_key],
          ["quarantine", row.public_derivative_key],
        ] as const) {
          if (key) referenced.add(`${bucket}:${key}`)
        }
      }
      return referenced
    }

    let reports = await planLive()
    for (const { name, report } of reports) {
      console.log(`\nlive ${name}: ${describeReport(report, PRINT_LIMIT).join("\n     ")}`)
    }

    if (apply) {
      const removals = reports.flatMap(({ report }) => removalPlan(report))
      console.log(`\napply: removing ${removals.length} object(s) this scan owns and no live row names`)
      for (const removal of removals) {
        const stillNamed = (await referencedNow()).has(`${removal.bucket}:${removal.key}`)
        if (stillNamed) {
          console.log(
            `  kept ${removal.bucket} key=${removal.fingerprint} — a live row names it now`
          )
          continue
        }
        try {
          // Erasure in the bucket sense: every version, not a delete marker.
          await live.storage.purge(removal.bucket, removal.key)
          console.log(`  removed ${removal.bucket} key=${removal.fingerprint}`)
        } catch (error) {
          fail(
            `remove ${removal.bucket} key=${removal.fingerprint}`,
            (error as Error).name || "DELETE_FAILED"
          )
        }
      }
      reports = await planLive()
      for (const { name, report } of reports) {
        console.log(`\nafter apply ${name}: ${describeReport(report, PRINT_LIMIT).join("\n            ")}`)
      }
    }

    const unsafe = reports.filter(({ report }) => !report.safe)
    if (unsafe.length > 0) {
      for (const { name, report } of unsafe) {
        const summary =
          report.dangling.length + report.orphans.length + report.uncleared_tombstones.length > 0
            ? "the database and the private buckets disagree"
            : "the bucket listing could not certify absence"
        failures.push(`live reconciliation (${name}): ${summary}`)
        console.error(`  FAIL live reconciliation (${name}): ${summary}`)
        if (restoreGate) {
          console.error(
            "  do not re-enable the application against this state: reconcile the objects first"
          )
        }
      }
    } else if (reports.some(({ report }) => report.stale_staging.length > 0)) {
      console.log(
        "\nlive: stale staging copies remain; re-run with --apply to remove them"
      )
    } else {
      console.log("\nlive: the database and the private buckets agree")
    }
  }

  console.log(`\n${passes} passed, ${failures.length} failed`)
  if (failures.length > 0) {
    for (const failure of failures) console.error(`FAIL ${failure}`)
    throw new Error(`verify:object-existence found ${failures.length} problem(s)`)
  }
  console.log("verify:object-existence OK")
}
