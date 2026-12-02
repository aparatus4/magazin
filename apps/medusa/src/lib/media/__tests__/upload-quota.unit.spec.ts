import {
  DAILY_OBJECT_QUOTA,
  DAILY_STORAGE_BYTE_QUOTA,
  decideUploadQuota,
  quotaResetAt,
  quotaWindowStart,
} from "../upload-quota"

/**
 * The customer's daily private-storage budget (§8.7.3 I). A bug here either lets
 * one account fill the bucket or refuses a legitimate photograph — both are
 * customer-visible, so the window arithmetic and the refusal shape are pinned.
 */

const MiB = 1024 * 1024

describe("quotaWindowStart / quotaResetAt", () => {
  it("opens and closes at UTC midnight, not local midnight", () => {
    const now = new Date("2026-12-02T23:59:59.500Z")
    expect(quotaWindowStart(now).toISOString()).toBe("2026-12-02T00:00:00.000Z")
    expect(quotaResetAt(now).toISOString()).toBe("2026-12-03T00:00:00.000Z")
  })

  it("resets in at least one second even at the last instant", () => {
    const decision = decideUploadQuota({
      usage: { objects: DAILY_OBJECT_QUOTA, bytes: 0 },
      requested_bytes: 1,
      now: new Date("2026-12-02T23:59:59.999Z"),
    })
    expect(decision.allowed).toBe(false)
    if (decision.allowed) throw new Error("expected a refusal")
    expect(decision.retry_after_seconds).toBe(1)
    expect(decision.reset_at).toBe("2026-12-03T00:00:00.000Z")
  })
})

describe("decideUploadQuota", () => {
  it("allows a request inside both budgets and reports what is left", () => {
    const decision = decideUploadQuota({
      usage: { objects: 3, bytes: 10 * MiB },
      requested_bytes: 5 * MiB,
      now: new Date("2026-12-02T10:00:00.000Z"),
    })
    expect(decision).toEqual({
      allowed: true,
      remaining_bytes: 500 * MiB - 15 * MiB,
      remaining_objects: DAILY_OBJECT_QUOTA - 4,
      window_start: "2026-12-02T00:00:00.000Z",
    })
  })

  it("allows a request that exactly fills the byte budget", () => {
    const decision = decideUploadQuota({
      usage: { objects: 1, bytes: 500 * MiB - 20 * MiB },
      requested_bytes: 20 * MiB,
      now: new Date("2026-12-02T10:00:00.000Z"),
    })
    expect(decision.allowed).toBe(true)
    if (!decision.allowed) throw new Error("expected allowance")
    expect(decision.remaining_bytes).toBe(0)
  })

  it("refuses one byte over the budget, with the reset time", () => {
    const decision = decideUploadQuota({
      usage: { objects: 1, bytes: 500 * MiB - 20 * MiB },
      requested_bytes: 20 * MiB + 1,
      now: new Date("2026-12-02T10:00:00.000Z"),
    })
    expect(decision).toEqual({
      allowed: false,
      code: "QUOTA_EXCEEDED",
      reset_at: "2026-12-03T00:00:00.000Z",
      retry_after_seconds: 14 * 60 * 60,
      limit: "bytes",
    })
  })

  it("refuses the 41st object even when the bytes fit", () => {
    const decision = decideUploadQuota({
      usage: { objects: DAILY_OBJECT_QUOTA, bytes: 1_000 },
      requested_bytes: 1_000,
      now: new Date("2026-12-02T10:00:00.000Z"),
    })
    expect(decision.allowed).toBe(false)
    if (decision.allowed) throw new Error("expected a refusal")
    expect(decision.limit).toBe("objects")
  })

  it("names both budgets when both ran out", () => {
    const decision = decideUploadQuota({
      usage: { objects: DAILY_OBJECT_QUOTA, bytes: DAILY_STORAGE_BYTE_QUOTA },
      requested_bytes: 1,
      now: new Date("2026-12-02T10:00:00.000Z"),
    })
    expect(decision.allowed).toBe(false)
    if (decision.allowed) throw new Error("expected a refusal")
    expect(decision.limit).toBe("bytes_and_objects")
  })

  it("clamps nonsense usage instead of trusting it", () => {
    const decision = decideUploadQuota({
      usage: { objects: Number.NaN, bytes: -5 },
      requested_bytes: Number.POSITIVE_INFINITY,
      now: new Date("2026-12-02T10:00:00.000Z"),
    })
    // A non-finite claim is charged as zero, so the caller's own schema — not
    // this budget — is what refuses it.
    expect(decision.allowed).toBe(true)
  })
})
