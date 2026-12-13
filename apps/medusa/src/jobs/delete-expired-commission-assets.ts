import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import {
  deleteExpiredAssetsWorkflow,
  type DeleteExpiredAssetsWorkflowOutput,
} from "../workflows/commissions/delete-expired-assets"

/**
 * The hourly commission asset sweep (§9.6, D-35).
 *
 * Hourly rather than per-minute: nothing downstream of it is time-critical —
 * a photograph may live an hour past its 30-day deadline and nothing breaks —
 * and it is the only job in the repo that destroys rows. Both halves run in the
 * one workflow, so the intent-expiry sweep and the retention sweep can never
 * disagree about what counts as "still in use".
 *
 * It logs counts and failure codes only. No object key, no presigned URL and no
 * customer identifier reaches the log sink; a failure is already recorded on the
 * asset row by the workflow.
 */
export const config = {
  name: "delete-expired-commission-assets",
  schedule: "0 * * * *",
}

export default async function deleteExpiredCommissionAssets(
  container: MedusaContainer
): Promise<void> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  const { result, errors } = await deleteExpiredAssetsWorkflow(container).run({
    input: { cutoff: new Date() },
    throwOnError: false,
  })

  if (!result) {
    const message = (errors?.[0]?.error as Error | undefined)?.message ?? "unknown error"
    logger.error(`COMMISSION_ASSET_SWEEP_FAILED ${message.split("\n")[0]}`)
    return
  }

  const report: DeleteExpiredAssetsWorkflowOutput = result
  logger.info(
    `COMMISSION_ASSET_SWEEP expired=${report.expired_assets} ` +
      `retention=${report.retention_assets} objects=${report.objects_removed} ` +
      `kept_by_consent=${report.kept_by_promotion_consent} failures=${report.failures.length}`
  )

  // A per-asset failure is expected to clear on the next tick (the row is still
  // in the sweep); it is reported at warn so it is visible without failing the
  // job, because a failure that survives ticks is the signal, not one tick's.
  for (const failure of report.failures.slice(0, 10)) {
    logger.warn(
      `COMMISSION_ASSET_SWEEP_OBJECT_FAILED asset=${failure.asset_id} ` +
        `bucket=${failure.bucket} code=${failure.error}`
    )
  }
}
