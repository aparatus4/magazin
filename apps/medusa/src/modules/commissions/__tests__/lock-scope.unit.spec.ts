import { readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * The locks that close the payment and quota races must live inside the
 * transaction the guarded work runs in.
 *
 * MikroORM's `AbstractSqlConnection.execute(query, params, method, ctx)` only
 * applies `.transacting(ctx)` when a context is passed. `manager.getConnection()`
 * returns the driver's pooled connection, so
 * `manager.getConnection().execute(sql, params)` runs the statement on a
 * different backend and a `FOR UPDATE` or `pg_advisory_xact_lock` is released the
 * moment the statement returns — the race stays open.
 *
 * That is not theoretical: both locks were first written that way, and the
 * verifier's "the transition waits for the charge lock" cases still passed,
 * because an external holder blocks a stray lock statement too. Only reading the
 * source pins the scope, which is what this does.
 */
const source = readFileSync(join(__dirname, "..", "service.ts"), "utf8")

describe("lock statements are transaction-scoped", () => {
  it("never issues a lock through a pooled connection", () => {
    expect(source).not.toContain("getConnection().execute(")
  })

  it("locks the charge rows through the entity manager", () => {
    expect(source).toContain('manager.execute("select id from commission_charge')
    expect(source).toContain("for update")
  })

  it("takes the owner's quota lock through the entity manager", () => {
    expect(source).toContain('manager.execute("select pg_advisory_xact_lock')
  })
})
