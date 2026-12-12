import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import { createCommissionCustomerLink } from "../lib/commissions/customer-link"

/* eslint-disable no-console */

/**
 * `pnpm --dir apps/medusa commissions:backfill-links`
 *
 * Populates the Commission↔Customer Module Link for commissions created before
 * §9.6 #2354 wrote it at creation time. Read-only on rows it cannot reconcile:
 * a commission with several link rows or a mismatched owner is reported and
 * left alone, because guessing which customer owns it is exactly the mistake
 * the link exists to prevent.
 *
 * Idempotent: a commission with the correct single link is skipped.
 */
export default async function backfillCommissionCustomerLinks({
  container,
}: ExecArgs) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const { data } = await query.graph({
    entity: "commission",
    fields: ["id", "owner_customer_id"],
  })

  const commissions = data as { id: string; owner_customer_id: string }[]
  let created = 0
  let alreadyLinked = 0
  const needsReview: string[] = []

  for (const commission of commissions) {
    if (!commission.owner_customer_id) {
      needsReview.push(`${commission.id} (no owner_customer_id)`)
      continue
    }

    // Distinguish "no link" from "the wrong link(s)": only the first is safe to
    // fill in automatically.
    const link = container.resolve(
      ContainerRegistrationKeys.LINK
    ) as unknown as {
      list: (entryPoint: Record<string, Record<string, unknown>>) => Promise<
        { customer_id?: string }[]
      >
    }
    const rows = await link.list({
      customer: { customer_id: undefined },
      commissions: { commission_id: commission.id },
    })

    if (rows.length === 0) {
      await createCommissionCustomerLink(
        container,
        commission.id,
        commission.owner_customer_id
      )
      created += 1
      continue
    }
    if (
      rows.length === 1 &&
      rows[0]?.customer_id === commission.owner_customer_id
    ) {
      alreadyLinked += 1
      continue
    }
    needsReview.push(
      `${commission.id} (${rows.length} link rows; owner ${commission.owner_customer_id})`
    )
  }

  console.log(
    `commission customer links: ${created} created, ${alreadyLinked} already correct, ${needsReview.length} need review`
  )
  for (const row of needsReview) console.log(`  review: ${row}`)
  if (needsReview.length > 0) process.exitCode = 1
}
