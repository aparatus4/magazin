import { createHash } from "node:crypto"

import type { MediaBucket } from "./storage"

/**
 * Does the database agree with the bucket? (§8.7.3 K, §9.6 item 2357)
 *
 * A tombstone is a row that says "the bytes are gone". Nothing in Postgres can
 * prove the bytes are actually gone, and nothing in the bucket knows which
 * customer a key belonged to. The only authority is the pair, so this module
 * compares them and answers three questions:
 *
 * - **Dangling** — a live row names an object the bucket does not hold. After a
 *   restore into an empty or rolled-back bucket this is *every* live asset,
 *   which is exactly the drill §8.7.5 criterion 10 asks for (F-20).
 * - **Orphan** — the bucket holds an object no live row names. A tombstone whose
 *   bytes survived, or a sweep that removed the row but not the object, is an
 *   erasure failure: the photograph is still there under a key nobody looks at.
 * - **Uncleared tombstone** — a `deleted` row still carries a key. The key alone
 *   is not the bytes, but it is the only pointer to them, and a tombstone is
 *   supposed to have neither.
 *
 * Two findings are deliberately *not* corruption:
 *
 * - a **stale staging copy** — finalize deletes the staging object best-effort
 *   and a lifecycle rule catches the rest 24 h after intent expiry, so a
 *   leftover is a cleanup job, not a data-integrity failure;
 * - anything under another module's prefix (`v1/quotes/…`) — the private
 *   buckets are shared, so the scan is scoped to one prefix and only ever
 *   proposes removals inside it.
 *
 * The module is pure: no env, no `server-only`, no clock read. `now` is passed
 * in so the same fixture plans the same report whenever it runs.
 */

export type AssetExistenceState =
  | "intent"
  | "uploaded"
  | "quarantined"
  | "processing"
  | "available"
  | "rejected"
  | "deleted"
  | "expired"
  // Quote-only states (§9.7): the model's own lifecycle, same buckets.
  | "accepted"
  | "retryable_error"
  | "abandoned"

export type AssetExistenceRow = {
  id: string
  state: AssetExistenceState
  staging_key: string | null
  quarantine_key: string | null
  object_key: string | null
  /**
   * The worker's normalized preview (§9.6 item 2355). It lives in the
   * **quarantine** bucket under the ordinary owner prefix — there is no public
   * bucket in this checkout — so it is referenced and checked there.
   */
  preview_key?: string | null
  public_derivative_key: string | null
  intent_expires_at: Date | string | null
}

/** One object the bucket listing returned. */
export type ListedObject = { key: string; byteSize: number }

export type ObjectField =
  | "staging_key"
  | "quarantine_key"
  | "object_key"
  | "preview_key"
  | "public_derivative_key"

export type DanglingObjectRef = {
  asset_id: string
  state: AssetExistenceState
  field: ObjectField
  bucket: MediaBucket
  key: string
  fingerprint: string
}

export type OrphanObject = {
  bucket: MediaBucket
  key: string
  fingerprint: string
  byteSize: number
}

export type StaleStagingReason = "finalized" | "intent_expired"

export type StaleStagingObject = {
  asset_id: string
  bucket: "staging"
  key: string
  fingerprint: string
  reason: StaleStagingReason
}

export type UnclearedTombstone = {
  asset_id: string
  state: "deleted"
  field: ObjectField
  fingerprint: string
}

export type ObjectRemoval = { bucket: MediaBucket; key: string; fingerprint: string }

export type ObjectExistenceReport = {
  live_assets: number
  required_objects: number
  listed_objects: number
  dangling: DanglingObjectRef[]
  orphans: OrphanObject[]
  stale_staging: StaleStagingObject[]
  uncleared_tombstones: UnclearedTombstone[]
  /** A bucket with no objects at all while rows expect some: a rolled-back bucket. */
  bucket_empty_but_rows_expect_objects: boolean
  /** The listing hit the caller's cap, so absence cannot be proven. */
  truncated: boolean
  safe: boolean
}

export type ObjectExistenceInput = {
  assets: AssetExistenceRow[]
  objects: Partial<Record<MediaBucket, ListedObject[]>>
  now: Date
  /** Only objects under this prefix are considered. Defaults to commissions. */
  prefix?: string
  /** True when the bucket listing stopped at its cap. */
  truncated?: boolean
  /**
   * Module-specific lifecycle rules. The two modules share the buckets but not
   * their state tuples (a commission is `available` where a quote is `accepted`),
   * so the caller states which states must hold bytes. Omitted = commissions.
   */
  requirements?: ObjectExistenceRequirements
}

export type ObjectExistenceRequirements = {
  /** States whose staging object must still be present. */
  readonly staging?: ReadonlySet<string>
  /** States whose quarantined object must still be present. */
  readonly quarantine?: ReadonlySet<string>
  /** States whose bytes the sweeps should already have removed. */
  readonly erased?: ReadonlySet<string>
}

export const COMMISSION_OBJECT_PREFIX = "v1/commissions/"
/** The quote module's keys: same two buckets, its own container (§9.7 item 2563). */
export const QUOTE_OBJECT_PREFIX = "v1/quotes/"

/** A key never appears in a report or a log line — only this (§8.7.3 J). */
export function keyFingerprint(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 12)
}

const STAGING_REQUIRED: ReadonlySet<AssetExistenceState> = new Set(["uploaded"])

/**
 * States whose bytes must be in quarantine. `rejected` still holds its object
 * until the 7-day rule collects it, so a missing one there is corruption too.
 */
const QUARANTINE_REQUIRED: ReadonlySet<AssetExistenceState> = new Set([
  "quarantined",
  "processing",
  "available",
  "rejected",
])

/** States whose objects the sweeps are supposed to have removed. */
const ERASED_STATES: ReadonlySet<AssetExistenceState> = new Set(["deleted", "expired"])

/**
 * The quote module's rules (§9.7): one model file per asset, no preview and no
 * published derivative, and `accepted` / `retryable_error` still hold their
 * quarantined bytes. `abandoned` is erased like `expired` — the replacement
 * intent's sweep is the only thing that removes it.
 */
export const QUOTE_REQUIREMENTS: ObjectExistenceRequirements = {
  staging: new Set(["uploaded"]),
  quarantine: new Set([
    "quarantined",
    "processing",
    "accepted",
    "rejected",
    "retryable_error",
  ]),
  erased: new Set(["deleted", "expired", "abandoned"]),
}

/** The commission tuple, named so the prefix default has something to point at. */
export const COMMISSION_REQUIREMENTS: ObjectExistenceRequirements = {
  staging: STAGING_REQUIRED,
  quarantine: QUARANTINE_REQUIRED,
  erased: ERASED_STATES,
}

const asTime = (value: Date | string | null): number | null => {
  if (value === null) return null
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime()
  return Number.isNaN(time) ? null : time
}

export function planObjectReconciliation(input: ObjectExistenceInput): ObjectExistenceReport {
  const prefix = input.prefix ?? COMMISSION_OBJECT_PREFIX
  const now = input.now.getTime()
  // Module-specific lifecycle rules. The default follows the *prefix*, not the
  // caller: the two modules share the buckets but not their state tuples, so a
  // caller that names `v1/quotes/` and forgets the rule set would otherwise
  // demand nothing for an `accepted` quote row and certify an empty bucket as
  // safe — the exact failure the gate exists to catch.
  const requirements =
    input.requirements ??
    (prefix === QUOTE_OBJECT_PREFIX ? QUOTE_REQUIREMENTS : COMMISSION_REQUIREMENTS)
  const stagingRequired: ReadonlySet<string> = requirements.staging ?? STAGING_REQUIRED
  const quarantineRequired: ReadonlySet<string> =
    requirements.quarantine ?? QUARANTINE_REQUIRED
  const erasedStates: ReadonlySet<string> = requirements.erased ?? ERASED_STATES

  const buckets: MediaBucket[] = ["staging", "quarantine"]
  const present: Record<MediaBucket, Set<string>> = {
    staging: new Set(),
    quarantine: new Set(),
  }
  const listed: Record<MediaBucket, ListedObject[]> = { staging: [], quarantine: [] }

  for (const bucket of buckets) {
    for (const object of input.objects[bucket] ?? []) {
      if (!object.key.startsWith(prefix)) continue
      present[bucket].add(object.key)
      listed[bucket].push(object)
    }
  }

  const dangling: DanglingObjectRef[] = []
  const staleStaging: StaleStagingObject[] = []
  const uncleared: UnclearedTombstone[] = []
  /** `bucket:key` of every object a row still accounts for. */
  const referenced = new Set<string>()
  let liveAssets = 0
  let requiredObjects = 0

  for (const asset of input.assets) {
    if (asset.state === "deleted") {
      const tombstoneFields: ObjectField[] = [
        "staging_key",
        "quarantine_key",
        "object_key",
        "preview_key",
        "public_derivative_key",
      ]
      for (const field of tombstoneFields) {
        const key = asset[field]
        if (!key) continue
        uncleared.push({
          asset_id: asset.id,
          state: "deleted",
          field,
          fingerprint: keyFingerprint(key),
        })
      }
      // A tombstone accounts for nothing: anything at those keys is an orphan.
      continue
    }

    if (erasedStates.has(asset.state)) {
      // `expired` keeps its keys as history but its bytes are supposed to be
      // gone, so it references nothing either — a leftover is an orphan.
      continue
    }

    liveAssets += 1

    const stagingKey = asset.staging_key
    if (stagingKey) referenced.add(`staging:${stagingKey}`)
    // Everything the worker or a publish writes lives in the quarantine bucket:
    // the accepted object, the normalized preview and — once published — the
    // same preview named as the public derivative. A public bucket is a later,
    // env-only migration and is not listed here.
    for (const key of new Set(
      [asset.quarantine_key, asset.object_key, asset.preview_key, asset.public_derivative_key].filter(
        (value): value is string => typeof value === "string" && value.length > 0
      )
    )) {
      referenced.add(`quarantine:${key}`)
    }

    const required: { field: ObjectField; bucket: MediaBucket; key: string }[] = []
    const seen = new Set<string>()
    const demand = (field: ObjectField, bucket: MediaBucket, key: string | null) => {
      if (!key) return
      const identity = `${bucket}:${key}`
      if (seen.has(identity)) return
      seen.add(identity)
      required.push({ field, bucket, key })
    }

    if (stagingRequired.has(asset.state)) {
      demand("staging_key", "staging", asset.staging_key)
    }
    if (quarantineRequired.has(asset.state)) {
      // After finalize `object_key` and `quarantine_key` are the same value; the
      // object is the one the worker scans, so prefer it and fall back.
      if (asset.object_key) demand("object_key", "quarantine", asset.object_key)
      else if (asset.quarantine_key) demand("quarantine_key", "quarantine", asset.quarantine_key)
      // A pre-Migration20261202120000 row can name only the published
      // derivative (asset-delivery treats it as the fallback when the
      // quarantined original is gone). Demanding nothing there meant a live row
      // whose every object had vanished passed the gate as "safe", so whichever
      // copy the row still names is demanded in its place.
      else if (asset.public_derivative_key)
        demand("public_derivative_key", "quarantine", asset.public_derivative_key)
      else if (asset.preview_key) demand("preview_key", "quarantine", asset.preview_key)
    }

    requiredObjects += required.length
    for (const entry of required) {
      if (present[entry.bucket].has(entry.key)) continue
      dangling.push({
        asset_id: asset.id,
        state: asset.state,
        field: entry.field,
        bucket: entry.bucket,
        key: entry.key,
        fingerprint: keyFingerprint(entry.key),
      })
    }

    // A staging object that should already be gone. Finalize removes it
    // best-effort, so this is a cleanup candidate, never a fatal finding.
    if (stagingKey && present.staging.has(stagingKey)) {
      if (!stagingRequired.has(asset.state) && asset.state !== "intent") {
        staleStaging.push({
          asset_id: asset.id,
          bucket: "staging",
          key: stagingKey,
          fingerprint: keyFingerprint(stagingKey),
          reason: "finalized",
        })
      } else {
        const expiresAt = asTime(asset.intent_expires_at)
        if (expiresAt !== null && expiresAt < now) {
          staleStaging.push({
            asset_id: asset.id,
            bucket: "staging",
            key: stagingKey,
            fingerprint: keyFingerprint(stagingKey),
            reason: "intent_expired",
          })
        }
      }
    }
  }

  const orphans: OrphanObject[] = []
  for (const bucket of buckets) {
    for (const object of listed[bucket]) {
      if (referenced.has(`${bucket}:${object.key}`)) continue
      orphans.push({
        bucket,
        key: object.key,
        fingerprint: keyFingerprint(object.key),
        byteSize: object.byteSize,
      })
    }
  }

  const truncated = input.truncated === true
  const bucketEmpty =
    requiredObjects > 0 && listed.staging.length + listed.quarantine.length === 0

  return {
    live_assets: liveAssets,
    required_objects: requiredObjects,
    listed_objects: listed.staging.length + listed.quarantine.length,
    dangling,
    orphans,
    stale_staging: staleStaging,
    uncleared_tombstones: uncleared,
    bucket_empty_but_rows_expect_objects: bucketEmpty,
    truncated,
    // Stale staging is hygiene, not integrity: a leftover copy still gets
    // deleted, but it does not mean the database and the bucket disagree.
    safe: dangling.length === 0 && orphans.length === 0 && uncleared.length === 0 && !truncated,
  }
}

/**
 * What `--apply` would delete, deduplicated across buckets.
 *
 * Only orphans and stale staging copies reach this list. An object a live row
 * names is never here — a reconciler that can delete a referenced object turns
 * a mis-scan into data loss.
 */
export function removalPlan(report: ObjectExistenceReport): ObjectRemoval[] {
  const seen = new Set<string>()
  const removals: ObjectRemoval[] = []
  const add = (bucket: MediaBucket, key: string, fingerprint: string) => {
    const identity = `${bucket}:${key}`
    if (seen.has(identity)) return
    seen.add(identity)
    removals.push({ bucket, key, fingerprint })
  }

  for (const orphan of report.orphans) add(orphan.bucket, orphan.key, orphan.fingerprint)
  for (const stale of report.stale_staging) add(stale.bucket, stale.key, stale.fingerprint)
  return removals
}

/** Log-safe description: counts, states and fingerprints, never a key. */
export function describeReport(report: ObjectExistenceReport, limit = 20): string[] {
  const lines: string[] = [
    `assets=${report.live_assets} required_objects=${report.required_objects} listed_objects=${report.listed_objects}`,
    `dangling=${report.dangling.length} orphans=${report.orphans.length} stale_staging=${report.stale_staging.length} uncleared_tombstones=${report.uncleared_tombstones.length}`,
  ]

  if (report.bucket_empty_but_rows_expect_objects) {
    lines.push(
      "the private buckets hold no commission objects while live rows expect some: a restore into an empty or rolled-back bucket"
    )
  }
  if (report.truncated) {
    lines.push("the bucket listing hit its cap, so absence could not be proven")
  }

  for (const entry of report.dangling.slice(0, limit)) {
    lines.push(
      `  dangling ${entry.asset_id} state=${entry.state} ${entry.field} bucket=${entry.bucket} key=${entry.fingerprint}`
    )
  }
  for (const entry of report.orphans.slice(0, limit)) {
    lines.push(`  orphan bucket=${entry.bucket} key=${entry.fingerprint} bytes=${entry.byteSize}`)
  }
  for (const entry of report.stale_staging.slice(0, limit)) {
    lines.push(
      `  stale_staging asset=${entry.asset_id} reason=${entry.reason} key=${entry.fingerprint}`
    )
  }
  for (const entry of report.uncleared_tombstones.slice(0, limit)) {
    lines.push(
      `  uncleared_tombstone asset=${entry.asset_id} ${entry.field} key=${entry.fingerprint}`
    )
  }
  return lines
}
