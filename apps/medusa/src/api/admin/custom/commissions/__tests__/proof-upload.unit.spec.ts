import {
  AdminFinalizeUploadBodySchema,
  AdminProofUploadIntentBodySchema,
} from "../validators"

/**
 * The staff proof upload's body rules (§12 B-1).
 *
 * Two properties are load-bearing and neither is visible in a green E2E run: the
 * route mints a `proof` intent and cannot be talked into another role, and a
 * proof is decoded by the same worker as a source photo, so it is raster-only and
 * bounded. A body that names `role` must be a 400 rather than silently ignored —
 * "the server decides the role" is only true if the schema refuses to hear it.
 */

const valid = {
  content_type: "image/png",
  display_filename: "proof-rev-3.png",
  claimed_byte_size: 512 * 1024,
}

describe("the staff proof upload-intent body", () => {
  it("accepts the shape the board sends", () => {
    expect(AdminProofUploadIntentBodySchema.safeParse(valid).success).toBe(true)
  })

  it("refuses a body that tries to name the role", () => {
    const parsed = AdminProofUploadIntentBodySchema.safeParse({
      ...valid,
      role: "final",
    })

    expect(parsed.success).toBe(false)
    if (!parsed.success) {
      // `.strict()` reports the named key, not its path: the body has no `role`
      // field at all, and the 400 message names it so a caller can see why.
      const [issue] = parsed.error.issues
      expect(issue.code).toBe("unrecognized_keys")
      expect((issue as { keys?: string[] }).keys).toEqual(["role"])
    }
  })

  it("refuses a content type the worker would have to sniff", () => {
    for (const content_type of ["image/svg+xml", "application/pdf", "application/octet-stream"]) {
      expect(
        AdminProofUploadIntentBodySchema.safeParse({ ...valid, content_type }).success
      ).toBe(false)
    }
  })

  it("refuses a file over the decode ceiling", () => {
    const tooBig = 20 * 1024 * 1024 + 1
    expect(
      AdminProofUploadIntentBodySchema.safeParse({ ...valid, claimed_byte_size: tooBig }).success
    ).toBe(false)
  })

  it("refuses an empty or missing filename", () => {
    expect(
      AdminProofUploadIntentBodySchema.safeParse({ ...valid, display_filename: "   " }).success
    ).toBe(false)
    const { display_filename: _omitted, ...withoutFilename } = valid
    expect(AdminProofUploadIntentBodySchema.safeParse(withoutFilename).success).toBe(false)
  })
})

describe("the staff proof finalize body", () => {
  it("accepts a claim with or without a digest", () => {
    expect(AdminFinalizeUploadBodySchema.safeParse({ claimed_byte_size: 1024 }).success).toBe(true)
    expect(
      AdminFinalizeUploadBodySchema.safeParse({
        claimed_byte_size: 1024,
        client_sha256_claim: "a".repeat(64),
      }).success
    ).toBe(true)
  })

  it("refuses a claim that is not a byte count", () => {
    expect(AdminFinalizeUploadBodySchema.safeParse({}).success).toBe(false)
    expect(AdminFinalizeUploadBodySchema.safeParse({ claimed_byte_size: 0 }).success).toBe(false)
    expect(AdminFinalizeUploadBodySchema.safeParse({ claimed_byte_size: 1.5 }).success).toBe(false)
    expect(
      AdminFinalizeUploadBodySchema.safeParse({ claimed_byte_size: 1, bucket: "elsewhere" }).success
    ).toBe(false)
  })
})
