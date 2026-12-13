import {
  AUTH_RATE_LIMITS,
  authBucketFor,
  authIdentityKey,
} from "../auth-rate-limit"

/**
 * The credential budgets are the only control on `/auth/*`, so the mapping is
 * pinned here: a path that stops matching silently restores unlimited password
 * guesses, and that failure is invisible in every other test.
 */
describe("auth rate limits", () => {
  it("maps each credential path to its bucket", () => {
    expect(authBucketFor("/auth/user/emailpass")).toBe("auth:login-user")
    expect(authBucketFor("/auth/customer/emailpass")).toBe("auth:login-customer")
    expect(authBucketFor("/auth/user/emailpass/register")).toBe("auth:register-user")
    expect(authBucketFor("/auth/customer/emailpass/register")).toBe("auth:register-customer")
    expect(authBucketFor("/auth/user/register")).toBe("auth:register-user")
    expect(authBucketFor("/auth/customer/register")).toBe("auth:register-customer")
    // Medusa 2.23 registers these under `:actor_type/:auth_provider`, so the
    // provider is in the path. The provider-less form matched nothing on the wire
    // and left the reset endpoint — the one that mints a token and sends mail —
    // unthrottled.
    expect(authBucketFor("/auth/user/emailpass/reset-password")).toBe("auth:reset")
    expect(authBucketFor("/auth/customer/emailpass/reset-password")).toBe("auth:reset")
    expect(authBucketFor("/auth/customer/emailpass/update")).toBe("auth:reset")
    // Not a registered route (the provider is missing), but it still reaches the
    // generic `/auth/:actor/:provider` handler as an unknown provider, so a
    // bucket is harmless and an exclusion would be a second list to keep in sync.
    expect(authBucketFor("/auth/user/reset-password")).toBe("auth:login-user")
    // Providers other than emailpass take the same routes.
    expect(authBucketFor("/auth/customer/google")).toBe("auth:login-customer")
  })

  it("matches the shapes Express actually serves", () => {
    // Trailing slash, query string and case: Express routes case-insensitively,
    // so a matcher without `i` would skip the guard on a path that still works.
    expect(authBucketFor("/auth/user/emailpass/")).toBe("auth:login-user")
    expect(authBucketFor("/AUTH/Customer/EmailPass")).toBe("auth:login-customer")
    expect(authBucketFor("/auth/customer/emailpass?x=1")).toBe("auth:login-customer")
  })

  it("leaves every other auth route unmetered", () => {
    // Token refresh and session reads are not credential guesses, and metering
    // them would spend the budget of a signed-in user on normal traffic.
    expect(authBucketFor("/auth/session")).toBeNull()
    expect(authBucketFor("/auth/token/refresh")).toBeNull()
    expect(authBucketFor("/auth")).toBeNull()
    expect(authBucketFor("/store/custom/commissions")).toBeNull()
    // The provider list is a GET, not a credential surface. Any other provider
    // name is bucketed on purpose: Medusa serves `/auth/:actor/:provider`
    // generically, so an unknown name reaches the same handler and costs a 400.
    expect(authBucketFor("/auth/user/providers")).toBeNull()
    expect(authBucketFor("/auth/user/emailpassXYZ")).toBe("auth:login-user")
  })

  it("keys the attempted identity without keeping the address", () => {
    const key = authIdentityKey("Ana.Popescu@Example.com")

    // Same person, same budget: the case and the padding are not a fresh bucket.
    expect(authIdentityKey("  ana.popescu@example.COM ")).toBe(key)
    expect(key).toMatch(/^[a-f0-9]{32}$/)
    expect(key).not.toContain("ana")
    expect(key).not.toContain("@")
    // Different people, different budgets.
    expect(authIdentityKey("other@example.com")).not.toBe(key)
  })

  it("keeps the address budget looser than the identity budget", () => {
    for (const rule of Object.values(AUTH_RATE_LIMITS)) {
      // A shared studio or carrier address must not be the thing that locks out
      // a real customer; the per-email cap is the control that matters.
      expect(rule.perIp).toBeGreaterThan(rule.perIdentity)
      expect(rule.burst).toBeLessThanOrEqual(rule.perIdentity)
      expect(rule.windowMs).toBe(60 * 60 * 1000)
    }
  })
})
