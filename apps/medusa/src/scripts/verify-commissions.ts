import { ExecArgs } from "@medusajs/framework/types"

import {
  COMMISSION_TRANSITIONS,
  COMMISSION_TRANSITION_EDGES,
  COMMISSION_STATUSES,
  isCommissionTransitionAllowed,
} from "@forma/contracts/commission"

import { COMMISSIONS_MODULE } from "../modules/commissions"
import { COMMISSION_TRANSITION_GUARDS } from "../modules/commissions/service"

/* eslint-disable no-console */

/**
 * `pnpm --dir apps/medusa verify:commissions`
 *
 * Two phases:
 *
 * 1. Static: the transition table, the guard table and the status tuple agree —
 *    one guard per edge, no guard for an edge that cannot happen, no edge that
 *    leaves a terminal state.
 * 2. Runtime: when the commission tables exist, walk a throwaway commission
 *    through the brief → review → quote path and prove the CAS rejects a stale
 *    aggregate version. Skipped (and said so) while the migration is not applied.
 */
export default async function verifyCommissions({ container }: ExecArgs) {
  const failures: string[] = []

  const edges = [...COMMISSION_TRANSITION_EDGES].sort()
  const guarded = Object.keys(COMMISSION_TRANSITION_GUARDS).sort()

  if (edges.length !== guarded.length) {
    failures.push(
      `edge/guard count mismatch: ${edges.length} edges, ${guarded.length} guards`
    )
  }
  for (const edge of edges) {
    if (!COMMISSION_TRANSITION_GUARDS[edge]) failures.push(`unguarded edge ${edge}`)
  }
  for (const edge of guarded) {
    if (!edges.includes(edge as never)) failures.push(`guard for illegal edge ${edge}`)
  }
  for (const status of ["shipped", "cancelled"] as const) {
    if (COMMISSION_TRANSITIONS[status].length !== 0) {
      failures.push(`${status} must be terminal`)
    }
  }
  for (const status of COMMISSION_STATUSES) {
    if (!(status in COMMISSION_TRANSITIONS)) failures.push(`no table entry for ${status}`)
    for (const to of COMMISSION_TRANSITIONS[status]) {
      if (!isCommissionTransitionAllowed(status, to)) {
        failures.push(`table/validator disagree on ${status}>${to}`)
      }
    }
  }

  console.log(
    `static: ${COMMISSION_STATUSES.length} statuses, ${edges.length} edges, ${guarded.length} guards, ${failures.length} problem(s)`
  )

  const service = container.resolve(COMMISSIONS_MODULE) as any

  let schemaReady = true
  try {
    await service.listCommissions({}, { take: 1 })
  } catch (error) {
    schemaReady = false
    console.log(
      "runtime: SKIPPED — the commission tables are not migrated yet " +
        `(${(error as Error).message.split("\n")[0]})`
    )
  }

  if (schemaReady) {
    const created = await service.createCommission({
      owner_customer_id: "cus_verify",
      subject_type: "person",
      style_key: "classical",
      size_key: "24cm",
      finish_key: "sandstone",
      consent_version: "verify",
      actor: { kind: "customer", id: "cus_verify", roles: [] },
    })

    if (created.status !== "brief_received" || created.aggregate_version !== 1) {
      failures.push("create-commission did not start at brief_received/1")
    }
    if (created.proof_revision !== 0) failures.push("create-commission set a proof revision")

    try {
      // Not staff: this must be refused by the guard table, not merely by a route.
      await service.transitionCommission({
        id: created.id,
        expected_status: "brief_received",
        expected_aggregate_version: 1,
        to_status: "review",
        actor: { kind: "customer", id: "cus_verify", roles: [] },
      })
      failures.push("customer was allowed to move brief_received>review")
    } catch {
      // expected
    }

    const review = await service.transitionCommission({
      id: created.id,
      expected_status: "brief_received",
      expected_aggregate_version: 1,
      to_status: "review",
      actor: { kind: "user", id: "user_verify", roles: ["artist"] },
    })
    if (review.commission.status !== "review" || review.commission.aggregate_version !== 2) {
      failures.push("transition did not increment the aggregate version")
    }
    if (review.event.aggregate_version !== 2) failures.push("event did not record the new version")

    try {
      await service.transitionCommission({
        id: created.id,
        expected_status: "brief_received",
        expected_aggregate_version: 1,
        to_status: "review",
        actor: { kind: "user", id: "user_verify", roles: ["artist"] },
      })
      failures.push("a stale aggregate version was accepted")
    } catch (error) {
      const message = (error as Error).message ?? ""
      if (!message.includes("STALE")) {
        failures.push(`stale CAS answered ${message}`)
      }
    }

    await service.deleteCommissions([created.id])
    console.log("runtime: state machine, actor guard and stale CAS verified, fixture removed")
  }

  if (failures.length > 0) {
    for (const failure of failures) console.error(`FAIL ${failure}`)
    throw new Error(`verify:commissions found ${failures.length} problem(s)`)
  }

  console.log("verify:commissions OK")
}
