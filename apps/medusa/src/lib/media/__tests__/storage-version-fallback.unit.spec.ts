import { isVersionListingUnsupported } from "../storage"

/**
 * R2 does not implement `ListObjectVersions`, so erasure there must fall back to
 * a plain delete. The danger in that fallback is the *other* direction: if a real
 * failure is mistaken for "unsupported", the live object is deleted, every older
 * version stays, and a customer's photograph remains recoverable by version id —
 * silently. So the decision is pinned here, both ways.
 */
describe("version-listing capability detection", () => {
  it("recognises the provider saying it has no version listing", () => {
    expect(isVersionListingUnsupported({ name: "NotImplemented" })).toBe(true)
    expect(isVersionListingUnsupported({ $metadata: { httpStatusCode: 501 } })).toBe(true)
    expect(
      isVersionListingUnsupported({ message: "The requested operation is not implemented" })
    ).toBe(true)
    expect(
      isVersionListingUnsupported({ name: "InvalidArgument", message: "ListObjectVersions is not supported" })
    ).toBe(true)
  })

  it("does not mistake a real failure for a capability gap", () => {
    expect(isVersionListingUnsupported({ name: "AccessDenied", $metadata: { httpStatusCode: 403 } })).toBe(false)
    expect(isVersionListingUnsupported({ name: "TimeoutError" })).toBe(false)
    expect(isVersionListingUnsupported({ $metadata: { httpStatusCode: 500 } })).toBe(false)
    expect(isVersionListingUnsupported(new Error("socket hang up"))).toBe(false)
    expect(isVersionListingUnsupported(null)).toBe(false)
    expect(isVersionListingUnsupported(undefined)).toBe(false)
    expect(isVersionListingUnsupported("nope")).toBe(false)
  })
})
