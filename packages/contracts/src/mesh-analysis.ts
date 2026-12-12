import { z } from "zod"

/**
 * §8.7.4 V1 vocabularies, exported as tuples.
 *
 * The parser result below still owns the schema (this file defines it exactly
 * once), but a read-side projection — the customer's analysis DTO in
 * `quote.ts` — has to name the same codes. Exporting the tuples stops that
 * projection from growing a slightly different spelling of `review_required`.
 */
export const MESH_VALID_RESULTS = ["valid", "review_required"] as const
export type MeshValidResult = (typeof MESH_VALID_RESULTS)[number]

export const MESH_UNITS = ["mm", "inch", "unknown"] as const
export type MeshUnit = (typeof MESH_UNITS)[number]

export const MESH_REVIEW_REASONS = [
  "unknown_unit",
  "non_manifold",
  "open_shell",
  "multi_shell",
  "volume_ratio_low",
  "volume_ratio_high",
  "near_build_limit",
] as const
export type MeshReviewReason = (typeof MESH_REVIEW_REASONS)[number]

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
export type MeshRejectionReason = (typeof MESH_REJECTION_REASONS)[number]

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
