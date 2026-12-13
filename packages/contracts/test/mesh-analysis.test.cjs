/**
 * The V1 mesh-analysis union (PLAN.md §8.7.4 V1, §9.7 items 2571/2585).
 *
 * The worker keeps a mirrored copy of this schema because its image ships
 * without the workspace packages; both halves read `fixtures/mesh-analysis.json`
 * so a one-sided edit fails one of the two suites.
 */
const assert = require("node:assert/strict")
const { test, describe } = require("node:test")

const {
  MeshAnalysisResultSchema,
  MESH_REJECTION_REASONS,
  MESH_REVIEW_REASONS,
  MESH_UNITS,
} = require("../dist/mesh-analysis.js")

const fixture = require("./fixtures/mesh-analysis.json")

describe("mesh analysis result (V1)", () => {
  test("the three fixtures are valid documents", () => {
    for (const name of ["valid", "review_required", "rejected"]) {
      const parsed = MeshAnalysisResultSchema.safeParse(fixture[name])
      assert.equal(parsed.success, true, `${name}: ${parsed.success ? "" : JSON.stringify(parsed.error.issues)}`)
    }
  })

  test("a rejection carries no geometry and no reasons", () => {
    const { bounds_mm, volume_mm3 } = fixture.valid
    assert.equal(
      MeshAnalysisResultSchema.safeParse({ ...fixture.rejected, bounds_mm, volume_mm3 }).success,
      false,
    )
    assert.equal(MeshAnalysisResultSchema.safeParse({ ...fixture.rejected, reasons: [] }).success, false)
  })

  test("degenerate bounds and unknown fields are refused", () => {
    assert.equal(
      MeshAnalysisResultSchema.safeParse({
        ...fixture.valid,
        bounds_mm: { x: 0, y: 0, z: 0 },
      }).success,
      false,
    )
    for (const extra of [{ object_key: "v1/quotes/q/a/b.stl" }, { path: "/tmp/input.bin" }, { trace: "x" }]) {
      assert.equal(MeshAnalysisResultSchema.safeParse({ ...fixture.valid, ...extra }).success, false)
    }
  })

  test("the vocabularies are closed", () => {
    assert.deepEqual([...MESH_UNITS], ["mm", "inch", "unknown"])
    assert.equal(MESH_REVIEW_REASONS.includes("near_build_limit"), true)
    assert.equal(MESH_REJECTION_REASONS.includes("E_TIMEOUT"), true)
    assert.equal(
      MeshAnalysisResultSchema.safeParse({ ...fixture.valid, reasons: ["looks_fine"] }).success,
      false,
    )
    assert.equal(
      MeshAnalysisResultSchema.safeParse({ ...fixture.rejected, reason: "E_STACKTRACE" }).success,
      false,
    )
  })

  test("zero on two axes is allowed when one axis is positive", () => {
    assert.equal(
      MeshAnalysisResultSchema.safeParse({ ...fixture.valid, bounds_mm: { x: 0, y: 0, z: 4 } }).success,
      true,
    )
  })
})
