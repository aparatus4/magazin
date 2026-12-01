import { ExecArgs } from "@medusajs/framework/types"

import { COMMISSIONS_MODULE } from "../modules/commissions"

export default async function probe({ container }: ExecArgs) {
  const svc = container.resolve(COMMISSIONS_MODULE) as any
  const actor = { kind: "user", id: "user_probe", roles: ["artist"] }

  console.log("STEP 1 create")
  const created = await svc.createCommission({
    owner_customer_id: "cus_probe",
    subject_type: "person",
    style_key: "classical",
    size_key: "24cm",
    finish_key: "sandstone",
    consent_version: "probe",
    actor,
  })
  console.log("CREATED " + JSON.stringify({ id: created.id, status: created.status }))

  console.log("STEP 2 count")
  const rows = await svc.listCommissions({})
  console.log("COUNT " + rows.length)

  console.log("STEP 3 append event separately")
  const event = await svc.appendEvent({
    commission_id: created.id,
    rule: "probe:manual",
    fromStatus: null,
    toStatus: null,
    actor,
    aggregateVersion: 1,
    proofRevision: 0,
  })
  console.log("EVENT " + event.id)

  console.log("STEP 4 cleanup")
  await svc.deleteCommissions([created.id])
  console.log("DONE")
}
