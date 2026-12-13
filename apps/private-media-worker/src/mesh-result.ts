import { z } from "zod"

/**
 * The analysis result the parser returns and the supervisor forwards
 * (§8.7.4 V1, §9.7 items 2567/2571).
 *
 * Mirrors `MeshAnalysisResultSchema` in `@forma/contracts/mesh-analysis`, which
 * stays the single authority for Medusa and the storefront. The worker keeps
 * its own copy because the image ships without the workspace packages, and both
 * halves are pinned to `packages/contracts/test/fixtures/mesh-analysis.json`, so
 * a one-sided edit fails a test.
 *
 * The supervisor validates this document before it signs anything: the sandbox
 * is untrusted, and a result that names another job, another asset, a stale
 * revision or a different digest is not forwarded at all.
 */

export const MESH_VALID_RESULTS = ["valid", "review_required"] as const
export const MESH_UNITS = ["mm", "inch", "unknown"] as const
export const MESH_REVIEW_REASONS = [
  "unknown_unit",
  "non_manifold",
  "open_shell",
  "multi_shell",
  "volume_ratio_low",
  "volume_ratio_high",
  "near_build_limit",
] as const
export const MESH_REJECTION_REASONS = [
  "E_SIZE",
  "E_MAGIC",
  "E_ARCHIVE",
  "E_BOMB",
  "E_XML",
  "E_REF",
  "E_COMPLEXITY",
  "E_GEOMETRY",
  "E_TIMEOUT",
  "E_RESULT",
] as const

const finite = z.number().finite()
const mm = finite.nonnegative().max(200_000)

const Base = z.object({
  schema_version: z.literal(1),
  job_id: z.string().uuid(),
  asset_id: z.string().min(1).max(128),
  spec_revision: z.number().int().positive(),
  input_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  parser_version: z.string().regex(/^\d+\.\d+\.\d+$/),
})

const Ok = Base.extend({
  result: z.enum(MESH_VALID_RESULTS),
  unit: z.enum(MESH_UNITS),
  bounds_mm: z
    .object({ x: mm, y: mm, z: mm })
    .strict()
    .refine((bounds) => Math.max(bounds.x, bounds.y, bounds.z) > 0, "degenerate bounds"),
  volume_mm3: finite.nonnegative().max(1e12),
  vertex_count: z.number().int().nonnegative().max(2_000_000),
  triangle_count: z.number().int().nonnegative().max(2_000_000),
  component_count: z.number().int().nonnegative().max(10_000),
  watertight: z.boolean(),
  manifold: z.boolean(),
  reasons: z.array(z.enum(MESH_REVIEW_REASONS)).max(8),
}).strict()

const Bad = Base.extend({
  result: z.literal("rejected"),
  reason: z.enum(MESH_REJECTION_REASONS),
}).strict()

export const MeshAnalysisResultSchema = z.discriminatedUnion("result", [Ok, Bad])
export type MeshAnalysisResult = z.infer<typeof MeshAnalysisResultSchema>

/**
 * The parser's stdout budget, and the supervisor's read ceiling for it.
 *
 * Defined in the sandbox protocol because the host-level runner imports it too;
 * re-exported here so every existing consumer keeps one import path.
 */
export { PARSER_MAX_OUTPUT_BYTES } from "./sandbox/mesh-protocol.ts"

export type ResultIdentityMismatch =
  | "JOB_MISMATCH"
  | "ASSET_MISMATCH"
  | "STALE_REVISION"
  | "HASH_MISMATCH"

/**
 * The document must describe the job that was actually run.
 *
 * A parser that invents a digest, or a sandbox that replays another job's
 * output, is caught here — before Medusa's own comparison, so the customer's
 * asset is never settled on evidence the supervisor cannot vouch for.
 */
export function resultMatchesJob(
  result: MeshAnalysisResult,
  job: { job_id: string; asset_id: string; spec_revision: number; sha256: string },
): { ok: true } | { ok: false; code: ResultIdentityMismatch } {
  if (result.job_id !== job.job_id) return { ok: false, code: "JOB_MISMATCH" }
  if (result.asset_id !== job.asset_id) return { ok: false, code: "ASSET_MISMATCH" }
  if (result.spec_revision !== job.spec_revision) return { ok: false, code: "STALE_REVISION" }
  if (result.input_sha256 !== job.sha256) return { ok: false, code: "HASH_MISMATCH" }
  return { ok: true }
}
