import {
  COMMISSION_OBJECT_PREFIX,
  describeReport,
  keyFingerprint,
  planObjectReconciliation,
  removalPlan,
  type AssetExistenceRow,
  type ObjectExistenceReport,
} from "../object-existence"
import { createMemoryMediaStorage } from "../testing"

/**
 * The reconciler is the only thing that compares Postgres with the private
 * buckets, and it is the gate a restore must pass before traffic returns
 * (§9.6 item 2357, §8.7.5 criterion 10). Wrong in the safe direction it blocks a
 * launch; wrong in the other it certifies a bucket full of photographs the
 * customer asked to have deleted. So the decisions are pinned here, without a
 * database or a network, and the CLI script is left to prove the wiring.
 */

const NOW = new Date("2026-12-02T12:00:00.000Z")
const key = (name: string) => `${COMMISSION_OBJECT_PREFIX}cus_test/${name}/${name}.png`

const asset = (overrides: Partial<AssetExistenceRow> & { id: string }): AssetExistenceRow => ({
  state: "available",
  staging_key: null,
  quarantine_key: null,
  object_key: null,
  public_derivative_key: null,
  intent_expires_at: null,
  ...overrides,
})

const plan = (
  assets: AssetExistenceRow[],
  objects: Partial<Record<"staging" | "quarantine", { key: string; byteSize: number }[]>> = {},
  extra: { truncated?: boolean; prefix?: string } = {}
): ObjectExistenceReport => planObjectReconciliation({ assets, objects, now: NOW, ...extra })

const listing = (...keys: string[]) => keys.map((k) => ({ key: k, byteSize: 10 }))

describe("object existence reconciliation", () => {
  it("demands the published derivative when it is the only copy a live row names", () => {
    // A pre-Migration20261202120000 row: the quarantined original is gone and
    // `public_derivative_key` is all that is left. Requiring nothing made a row
    // whose every object had vanished look like a safe pair.
    const derivativeOnly = asset({ id: "legacy", public_derivative_key: key("deriv") })

    const missing = plan([derivativeOnly])
    expect(missing.safe).toBe(false)
    expect(missing.required_objects).toBe(1)
    expect(missing.dangling[0]).toMatchObject({
      field: "public_derivative_key",
      bucket: "quarantine",
    })

    const present = plan([derivativeOnly], { quarantine: listing(key("deriv")) })
    expect(present.safe).toBe(true)
  })

  it("passes a pair where every live row has its object and the bucket holds nothing else", () => {
    const report = plan(
      [
        asset({ id: "a1", state: "uploaded", staging_key: key("stage") }),
        asset({ id: "a2", object_key: key("q"), quarantine_key: key("q") }),
        asset({ id: "a3", state: "rejected", object_key: key("rej") }),
      ],
      { staging: listing(key("stage")), quarantine: listing(key("q"), key("rej")) }
    )

    expect(report.safe).toBe(true)
    expect(report.dangling).toHaveLength(0)
    expect(report.orphans).toHaveLength(0)
    expect(report.required_objects).toBe(3)
    expect(report.live_assets).toBe(3)
  })

  it("counts a finalized row's object once, not once per column", () => {
    const report = plan(
      [asset({ id: "a1", object_key: key("q"), quarantine_key: key("q") })],
      { quarantine: listing(key("q")) }
    )

    expect(report.required_objects).toBe(1)
    expect(report.safe).toBe(true)
  })

  it("flags a live row whose object is not in the bucket", () => {
    const report = plan([asset({ id: "a1", object_key: key("gone") })])

    expect(report.safe).toBe(false)
    expect(report.dangling).toHaveLength(1)
    expect(report.dangling[0]).toMatchObject({
      asset_id: "a1",
      field: "object_key",
      bucket: "quarantine",
    })
  })

  it("detects a restore into an empty bucket", () => {
    const report = plan([
      asset({ id: "a1", object_key: key("one") }),
      asset({ id: "a2", state: "processing", object_key: key("two") }),
    ])

    expect(report.bucket_empty_but_rows_expect_objects).toBe(true)
    expect(report.dangling).toHaveLength(2)
    expect(report.safe).toBe(false)
  })

  it("calls bytes under no live row an orphan and plans their removal", () => {
    const ghost = key("ghost")
    const report = plan([asset({ id: "a1", state: "deleted" })], {
      quarantine: listing(ghost),
    })

    expect(report.orphans).toHaveLength(1)
    expect(report.orphans[0].fingerprint).toBe(keyFingerprint(ghost))
    expect(removalPlan(report)).toEqual([
      { bucket: "quarantine", key: ghost, fingerprint: keyFingerprint(ghost) },
    ])
    expect(report.safe).toBe(false)
  })

  it("never plans removal of an object a live row names", () => {
    const live = key("live")
    const report = plan(
      [asset({ id: "a1", object_key: live, staging_key: key("stale") })],
      { quarantine: listing(live), staging: listing(key("stale")) }
    )

    const planned = removalPlan(report).map((entry) => entry.key)
    expect(planned).not.toContain(live)
    expect(planned).toContain(key("stale"))
  })

  it("treats a leftover staging copy as stale, not as corruption", () => {
    const report = plan(
      [asset({ id: "a1", staging_key: key("stale"), object_key: key("q") })],
      { staging: listing(key("stale")), quarantine: listing(key("q")) }
    )

    expect(report.safe).toBe(true)
    expect(report.stale_staging).toHaveLength(1)
    expect(report.stale_staging[0].reason).toBe("finalized")
  })

  it("leaves an unexpired in-flight upload alone and collects an expired one", () => {
    const fresh = plan(
      [
        asset({
          id: "a1",
          state: "intent",
          staging_key: key("s"),
          intent_expires_at: new Date(NOW.getTime() + 60_000),
        }),
      ],
      { staging: listing(key("s")) }
    )
    expect(fresh.stale_staging).toHaveLength(0)

    const expired = plan(
      [
        asset({
          id: "a1",
          state: "intent",
          staging_key: key("s"),
          intent_expires_at: new Date(NOW.getTime() - 60_000),
        }),
      ],
      { staging: listing(key("s")) }
    )
    expect(expired.stale_staging[0]?.reason).toBe("intent_expired")
    expect(expired.safe).toBe(true)
  })

  it("reports a tombstone that still carries any key", () => {
    const report = plan([
      asset({
        id: "a1",
        state: "deleted",
        object_key: key("left"),
        public_derivative_key: key("pub"),
      }),
    ])

    expect(report.uncleared_tombstones.map((entry) => entry.field).sort()).toEqual([
      "object_key",
      "public_derivative_key",
    ])
    expect(report.safe).toBe(false)
  })

  it("does not expect objects for expired rows, but does not let their bytes hide", () => {
    const leftover = key("leftover")
    const report = plan([asset({ id: "a1", state: "expired", object_key: leftover })], {
      quarantine: listing(leftover),
    })

    expect(report.dangling).toHaveLength(0)
    expect(report.orphans).toHaveLength(1)
  })

  it("ignores objects under another module's prefix", () => {
    const report = plan([], {
      quarantine: listing("v1/quotes/cus_test/model/model.stl", key("commission")),
    })

    expect(report.orphans).toHaveLength(1)
    expect(removalPlan(report).map((entry) => entry.key)).toEqual([key("commission")])
  })

  it("cannot certify safety from a truncated listing", () => {
    const report = plan([asset({ id: "a1", object_key: key("q") })], { quarantine: listing(key("q")) }, { truncated: true })

    expect(report.safe).toBe(false)
    expect(describeReport(report).join("\n")).toContain("hit its cap")
  })

  it("keeps raw keys out of a report and out of a fingerprint", () => {
    const secretish = key("very-private-name")
    const report = plan([asset({ id: "a1", object_key: secretish })])

    const text = describeReport(report).join("\n")
    expect(text).not.toContain(secretish)
    expect(text).toContain(keyFingerprint(secretish))
    expect(keyFingerprint(secretish)).not.toBe(secretish)
    expect(keyFingerprint(secretish)).toHaveLength(12)
  })

  it("removes every version on purge, and only marks on remove", async () => {
    const storage = createMemoryMediaStorage()
    const target = key("versioned")
    await storage.put("quarantine", target, Buffer.alloc(4), "image/png")
    storage.simulateVersion("quarantine", target)
    storage.simulateVersion("quarantine", target)
    expect(storage.versionCount("quarantine", target)).toBe(3)

    // A plain delete hides the object but leaves the bytes recoverable.
    await storage.remove("quarantine", target)
    expect(await storage.head("quarantine", target)).toBeNull()
    expect(storage.versionCount("quarantine", target)).toBe(3)

    // Erasure: every version goes, and a second purge is a no-op.
    const removed = await storage.purge("quarantine", target)
    expect(removed).toBe(3)
    expect(storage.versionCount("quarantine", target)).toBe(0)
    expect(await storage.purge("quarantine", target)).toBe(0)
  })

  it("re-reads a real listing through the MediaStorage interface", async () => {
    const storage = createMemoryMediaStorage()
    await storage.put("quarantine", key("kept"), Buffer.alloc(9), "image/png")
    await storage.put("staging", key("uploading"), Buffer.alloc(7), "image/png")

    const [staging, quarantine] = await Promise.all([
      storage.list("staging", { prefix: COMMISSION_OBJECT_PREFIX }),
      storage.list("quarantine", { prefix: COMMISSION_OBJECT_PREFIX }),
    ])
    const report = planObjectReconciliation({
      assets: [
        asset({ id: "a1", object_key: key("kept") }),
        asset({ id: "a2", state: "uploaded", staging_key: key("uploading") }),
      ],
      objects: { staging, quarantine },
      now: NOW,
    })

    expect(quarantine).toEqual([{ key: key("kept"), byteSize: 9 }])
    expect(report.safe).toBe(true)

    for (const entry of removalPlan(report)) await storage.remove(entry.bucket, entry.key)
    expect(await storage.list("quarantine")).toEqual([{ key: key("kept"), byteSize: 9 }])
  })
})
