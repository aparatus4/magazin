import type { MediaResult } from "@forma/contracts/commission"

/**
 * What a worker result means for one asset row (§8.7.3 E9).
 *
 * Pure: the route, the workflow and the tests all need this comparison, and none
 * of them should need a database to reason about it. The four questions are, in
 * order:
 *
 * 1. **Is this the asset the result names?** The body carries an `asset_id`; a
 *    result for a different asset is refused, not applied to whatever was asked
 *    for. (The route resolves the asset *from* the body for this reason.)
 * 2. **Is the job the same kind?** A `proof` result can only settle a proof
 *    asset. Roles are not interchangeable.
 * 3. **Does the worker's evidence match the bytes Medusa measured?** Finalize
 *    hashed the stored object itself; `input_sha256` must equal that trusted
 *    hash. A worker that scanned something else — a swapped object, a replayed
 *    job — cannot advance the asset.
 * 4. **Is the asset still where the result applies?** Only `processing` is
 *    writable. An identical resend is a replay (200, no write); anything else in
 *    a terminal state is a conflict.
 *
 * The accepted object key is never taken from the result: it is the quarantine
 * key this row already holds, which is what makes a compromised worker unable to
 * point delivery at another asset's bytes.
 */

export type WorkerResultAsset = {
  id: string
  commission_id: string
  role: string
  state: string
  quarantine_key: string | null
  sha256: string | null
  byte_size: number | null
}

export type WorkerResultRefusalCode =
  | "ASSET_NOT_FOUND"
  | "ASSET_GONE"
  | "WORKER_RESULT_STALE"
  | "WORKER_RESULT_HASH_MISMATCH"
  | "WORKER_RESULT_INCOMPLETE"
  | "WORKER_RESULT_CONFLICT"

export type WorkerResultApply =
  | {
      kind: "apply"
      outcome: "clean"
      /** Always the row's quarantine key — never a key from the request. */
      object_key: string
      /** The worker's normalized preview, or null when its PUT failed. */
      preview_key: string | null
      /** Finalize-measured truth, re-asserted as equal to the worker's digest. */
      sha256: string
      /** The measured byte count, which is also the delivery read cap. */
      byte_size: number
      /**
       * The worker reports no scanner version (its result contract carries the
       * normalizer's, not clamd's), so this stays null rather than claiming a
       * signature-database version nobody measured.
       */
      scanner_version: null
      normalizer_version: string
      reason_code: null
    }
  | {
      kind: "apply"
      outcome: "rejected"
      object_key: null
      preview_key: null
      sha256: null
      byte_size: null
      scanner_version: null
      normalizer_version: string
      reason_code: string
    }

export type WorkerResultDecision =
  | WorkerResultApply
  | { kind: "replay"; state: string }
  | { kind: "refuse"; code: WorkerResultRefusalCode }

const REPLAYABLE_STATES = new Set(["available", "rejected"])
const GONE_STATES = new Set(["deleted", "expired"])

export function decideWorkerResult(input: {
  asset: WorkerResultAsset | null
  result: MediaResult
}): WorkerResultDecision {
  const { asset, result } = input
  if (!asset) return { kind: "refuse", code: "ASSET_NOT_FOUND" }
  if (result.asset_id !== asset.id) return { kind: "refuse", code: "ASSET_NOT_FOUND" }
  if (result.kind !== asset.role) return { kind: "refuse", code: "WORKER_RESULT_CONFLICT" }
  if (GONE_STATES.has(asset.state)) return { kind: "refuse", code: "ASSET_GONE" }

  const workerDigest = result.input_sha256
  const trustedDigest = asset.sha256

  if (REPLAYABLE_STATES.has(asset.state)) {
    // A resend of the same outcome for the same bytes is a replay. Anything else
    // would overwrite a decided asset with a different verdict.
    const sameOutcome =
      (asset.state === "available" && result.result === "normalized") ||
      (asset.state === "rejected" && result.result === "rejected")
    const sameEvidence =
      workerDigest === null || trustedDigest === null || workerDigest === trustedDigest

    return sameOutcome && sameEvidence
      ? { kind: "replay", state: asset.state }
      : { kind: "refuse", code: "WORKER_RESULT_CONFLICT" }
  }

  if (asset.state !== "processing") return { kind: "refuse", code: "WORKER_RESULT_STALE" }

  if (result.result === "rejected") {
    if (workerDigest !== null && workerDigest !== trustedDigest) {
      return { kind: "refuse", code: "WORKER_RESULT_HASH_MISMATCH" }
    }
    return {
      kind: "apply",
      outcome: "rejected",
      object_key: null,
      preview_key: null,
      sha256: null,
      byte_size: null,
      scanner_version: null,
      normalizer_version: result.normalizer_version,
      reason_code: result.reason,
    }
  }

  if (!trustedDigest || workerDigest !== trustedDigest) {
    return { kind: "refuse", code: "WORKER_RESULT_HASH_MISMATCH" }
  }
  if (!asset.quarantine_key || !asset.byte_size || asset.byte_size <= 0) {
    return { kind: "refuse", code: "WORKER_RESULT_INCOMPLETE" }
  }

  /**
   * The preview must be the worker's object for *this* asset: the derivative
   * namespace, this asset's opaque id, a 22-character nonce and a `.webp`. A
   * result that points the derivative somewhere else is a compromised or
   * confused worker, and the publication gate would otherwise later sign a
   * stranger's key.
   *
   * The id is taken from the accepted key (its third segment) rather than from
   * the result, so the worker cannot nominate a different asset's preview.
   */
  let previewKey: string | null = null
  if (result.preview_key !== null) {
    const acceptedPublicAssetId = asset.quarantine_key.split("/")[3] ?? ""
    const expected = `v1/commissions/_previews/${acceptedPublicAssetId}/`
    const isOwnPreview =
      acceptedPublicAssetId.length > 0 &&
      result.preview_key.startsWith(expected) &&
      /^[A-Za-z0-9_-]{22}\.webp$/.test(result.preview_key.slice(expected.length)) &&
      result.preview_key.length <= 512
    if (!isOwnPreview) return { kind: "refuse", code: "WORKER_RESULT_CONFLICT" }
    previewKey = result.preview_key
  }

  return {
    kind: "apply",
    outcome: "clean",
    object_key: asset.quarantine_key,
    preview_key: previewKey,
    sha256: trustedDigest,
    byte_size: asset.byte_size,
    scanner_version: null,
    normalizer_version: result.normalizer_version,
    reason_code: null,
  }
}
