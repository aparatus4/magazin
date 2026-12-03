import type { MediaResult } from "@forma/contracts/commission"

import { decideWorkerResult, type WorkerResultAsset } from "../result-policy"

/**
 * The decision that turns a worker document into a state change, or into a
 * refusal. Wrong in one direction it publishes an unscanned file; wrong in the
 * other it strands a real photograph in `processing` forever. The cases below are
 * the ones the route and the workflow both rely on.
 */

const DIGEST = "a".repeat(64)
const OTHER_DIGEST = "b".repeat(64)

const asset = (overrides: Partial<WorkerResultAsset> = {}): WorkerResultAsset => ({
  id: "asset_01M8QXKC1KQDG8P61DEV39A8XX",
  commission_id: "com_01M8QXKC1KQDG8P61DEV39A8XX",
  role: "source_photo",
  state: "processing",
  quarantine_key: "v1/commissions/com_01M8QXKC1KQDG8P61DEV39A8XX/9c0b8c1e-0000-4000-8000-000000000000/abcdefghijklmnopqrstuv.png",
  sha256: DIGEST,
  byte_size: 12345,
  ...overrides,
})

const normalized = (overrides: Record<string, unknown> = {}): MediaResult =>
  ({
    schema_version: 1,
    result: "normalized",
    job_id: "0f7f6a5e-6f5f-4a7f-8e2b-6f9f0c1d2e3f",
    asset_id: "asset_01M8QXKC1KQDG8P61DEV39A8XX",
    kind: "source_photo",
    input_sha256: DIGEST,
    normalizer_version: "1.0.0",
    scan: "clean",
    source: { format: "png", width: 800, height: 600, bytes: 12345 },
    preview: { format: "webp", width: 800, height: 600, bytes: 4321, sha256: OTHER_DIGEST },
    // The worker's preview PUT is fail-soft: this fixture never uploaded one.
    preview_key: null,
    exif_stripped: true,
    normalized_at: "2026-12-02T10:00:00.000Z",
    ...overrides,
  }) as MediaResult

const rejected = (overrides: Record<string, unknown> = {}): MediaResult =>
  ({
    schema_version: 1,
    result: "rejected",
    job_id: "0f7f6a5e-6f5f-4a7f-8e2b-6f9f0c1d2e3f",
    asset_id: "asset_01M8QXKC1KQDG8P61DEV39A8XX",
    kind: "source_photo",
    input_sha256: DIGEST,
    reason: "E_INFECTED",
    retryable: false,
    normalizer_version: "1.0.0",
    rejected_at: "2026-12-02T10:00:00.000Z",
    ...overrides,
  }) as MediaResult

describe("decideWorkerResult", () => {
  it("applies a clean result with the row's own key and measured size", () => {
    const row = asset()
    const decision = decideWorkerResult({ asset: row, result: normalized() })
    expect(decision).toEqual({
      kind: "apply",
      outcome: "clean",
      object_key: row.quarantine_key,
      preview_key: null,
      sha256: DIGEST,
      byte_size: 12345,
      scanner_version: null,
      normalizer_version: "1.0.0",
      reason_code: null,
    })
  })

  it("never takes the key or the size from the document", () => {
    const row = asset()
    const decision = decideWorkerResult({
      asset: row,
      // A compromised worker cannot point delivery at another object…
      result: normalized({ object_key: "v1/commissions/other/asset/x.png", byte_size: 1 }),
    })
    expect(decision.kind).toBe("apply")
    if (decision.kind !== "apply") throw new Error("expected apply")
    expect(decision.object_key).toBe(row.quarantine_key)
    expect(decision.byte_size).toBe(12345)
  })

  it("refuses a missing asset and a result naming a different one", () => {
    expect(decideWorkerResult({ asset: null, result: normalized() })).toEqual({
      kind: "refuse",
      code: "ASSET_NOT_FOUND",
    })
    expect(
      decideWorkerResult({
        asset: asset(),
        result: normalized({ asset_id: "asset_01M8QXKC1KQDG8P61DEV39A8YY" }),
      })
    ).toEqual({ kind: "refuse", code: "ASSET_NOT_FOUND" })
  })

  it("refuses a role it does not match", () => {
    expect(decideWorkerResult({ asset: asset({ role: "proof" }), result: normalized() })).toEqual({
      kind: "refuse",
      code: "WORKER_RESULT_CONFLICT",
    })
  })

  it("refuses a digest that is not the one finalize measured", () => {
    expect(
      decideWorkerResult({ asset: asset(), result: normalized({ input_sha256: OTHER_DIGEST }) })
    ).toEqual({ kind: "refuse", code: "WORKER_RESULT_HASH_MISMATCH" })
  })

  it("refuses an asset that is not processing", () => {
    for (const state of ["intent", "uploaded", "quarantined"]) {
      expect(decideWorkerResult({ asset: asset({ state }), result: normalized() })).toEqual({
        kind: "refuse",
        code: "WORKER_RESULT_STALE",
      })
    }
  })

  it("refuses a tombstoned or expired asset before anything else", () => {
    for (const state of ["deleted", "expired"]) {
      expect(decideWorkerResult({ asset: asset({ state }), result: normalized() })).toEqual({
        kind: "refuse",
        code: "ASSET_GONE",
      })
    }
  })

  it("refuses a clean result when the row lost its key or size", () => {
    expect(decideWorkerResult({ asset: asset({ quarantine_key: null }), result: normalized() }))
      .toEqual({ kind: "refuse", code: "WORKER_RESULT_INCOMPLETE" })
    expect(decideWorkerResult({ asset: asset({ byte_size: null }), result: normalized() }))
      .toEqual({ kind: "refuse", code: "WORKER_RESULT_INCOMPLETE" })
  })

  it("replays an identical resend and refuses a contradictory one", () => {
    expect(decideWorkerResult({ asset: asset({ state: "available" }), result: normalized() })).toEqual({
      kind: "replay",
      state: "available",
    })
    expect(
      decideWorkerResult({ asset: asset({ state: "available" }), result: rejected() })
    ).toEqual({ kind: "refuse", code: "WORKER_RESULT_CONFLICT" })
    expect(
      decideWorkerResult({
        asset: asset({ state: "available" }),
        result: normalized({ input_sha256: OTHER_DIGEST }),
      })
    ).toEqual({ kind: "refuse", code: "WORKER_RESULT_CONFLICT" })
    expect(decideWorkerResult({ asset: asset({ state: "rejected" }), result: rejected() })).toEqual({
      kind: "replay",
      state: "rejected",
    })
  })

  it("records a rejection with its reason and no key", () => {
    expect(decideWorkerResult({ asset: asset(), result: rejected() })).toEqual({
      kind: "apply",
      outcome: "rejected",
      object_key: null,
      preview_key: null,
      sha256: null,
      byte_size: null,
      scanner_version: null,
      normalizer_version: "1.0.0",
      reason_code: "E_INFECTED",
    })
    // An infrastructure rejection is still a recorded outcome; a retry is the
    // operator's decision, not this function's.
    expect(decideWorkerResult({ asset: asset(), result: rejected({ reason: "E_SCAN_TIMEOUT", retryable: true }) }).kind)
      .toBe("apply")
  })

  it("refuses a rejection whose digest is not the stored one", () => {
    expect(
      decideWorkerResult({ asset: asset(), result: rejected({ input_sha256: OTHER_DIGEST }) })
    ).toEqual({ kind: "refuse", code: "WORKER_RESULT_HASH_MISMATCH" })
  })
})
