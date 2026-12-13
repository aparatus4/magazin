import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"

import { resolveQuotes } from "../lib/quotes/container"
import {
  QUOTE_EXPIRING_WINDOW_HOURS,
  QUOTE_NOTIFICATION_EVENT,
} from "../lib/quotes/notifications/policy"
import { expireQuoteWorkflow } from "../workflows/quotes/expire-quote"
import { deleteExpiredAssetsWorkflow } from "../workflows/quotes/delete-expired-assets"
import {
  purgeRetainedAssetsWorkflow,
  type PurgeRetainedAssetsWorkflowOutput,
} from "../workflows/quotes/purge-retained-assets"

/**
 * The hourly quote lifecycle sweep (§9.7 item 2578).
 *
 * Four duties, one schedule, so "what is still alive" has one answer:
 *
 * 1. `sent` offers past `expires_at` become `expired` (CAS — a customer who
 *    accepts at the same second wins, and the sweep skips the row);
 * 2. unfinalized upload intents past their own expiry lose their staging and
 *    quarantine bytes and are tombstoned;
 * 3. retained assets past §8.7.3 K's cutoffs are erased — only when the
 *    deployment has set `QUOTE_RETENTION_APPROVED=true` (D-2);
 * 4. offers expiring inside the warning window emit one `expiring` email each,
 *    deduplicated by `(quote_id, moment, revision)` on the notification row, so
 *    the hourly cadence cannot send the same warning twice.
 *
 * It logs counts and failure codes only: no object key, signed URL, filename or
 * customer identifier reaches the log sink.
 */
export const config = {
  name: "expire-quote-offers",
  schedule: "0 * * * *",
}

function errorLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.split("\n")[0] ?? "unknown error"
}

export default async function expireQuoteOffers(container: MedusaContainer): Promise<void> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  // 1. Offers past expiry.
  const expiry = await expireQuoteWorkflow(container).run({
    input: { cutoff: new Date() },
    throwOnError: false,
  })
  if (!expiry.result) {
    logger.error(`QUOTE_EXPIRY_SWEEP_FAILED ${errorLine(expiry.errors?.[0]?.error)}`)
  } else {
    logger.info(`QUOTE_EXPIRY_SWEEP expired=${expiry.result.expired}`)
  }

  // 2. Abandoned intents and their bytes.
  const intents = await deleteExpiredAssetsWorkflow(container).run({
    input: { cutoff: new Date() },
    throwOnError: false,
  })
  if (!intents.result) {
    logger.error(`QUOTE_INTENT_SWEEP_FAILED ${errorLine(intents.errors?.[0]?.error)}`)
  } else {
    logger.info(
      `QUOTE_INTENT_SWEEP expired=${intents.result.expired_assets} ` +
        `objects=${intents.result.objects_removed} failures=${intents.result.failures.length}`,
    )
  }

  // 3. Retention (§8.7.3 K), gated by legal approval (D-2).
  const retention = await purgeRetainedAssetsWorkflow(container).run({
    input: {},
    throwOnError: false,
  })
  if (!retention.result) {
    logger.error(`QUOTE_RETENTION_SWEEP_FAILED ${errorLine(retention.errors?.[0]?.error)}`)
  } else {
    const report: PurgeRetainedAssetsWorkflowOutput = retention.result
    if (!report.approved) {
      logger.info("QUOTE_RETENTION_SWEEP skipped=policy_not_approved")
    } else {
      logger.info(
        `QUOTE_RETENTION_SWEEP assets=${report.candidates} ` +
          `objects=${report.objects_removed} failures=${report.failures.length}`,
      )
      for (const failure of report.failures.slice(0, 10)) {
        logger.warn(
          `QUOTE_RETENTION_OBJECT_FAILED asset=${failure.asset_id} ` +
            `bucket=${failure.bucket} code=${failure.error}`,
        )
      }
    }
  }

  // 4. "Your offer is ending" — one event per quote inside the window. The
  //    notification dedupe key makes the next hourly tick a no-op for the same
  //    revision, so no local sent-marker table is needed.
  try {
    const now = new Date()
    const horizon = new Date(now.getTime() + QUOTE_EXPIRING_WINDOW_HOURS * 60 * 60 * 1000)
    const due = await resolveQuotes(container).listQuotesExpiringBetween(now, horizon)

    if (due.length > 0) {
      const eventBus = container.resolve(Modules.EVENT_BUS) as {
        emit: (events: { name: string; data: Record<string, unknown> }[]) => Promise<void>
      }
      await eventBus.emit(
        due.map((quote) => ({
          name: QUOTE_NOTIFICATION_EVENT,
          data: {
            quote_id: quote.id,
            moment: "expiring",
            revision: quote.aggregate_version,
          },
        })),
      )
    }

    logger.info(`QUOTE_EXPIRING_WARNINGS emitted=${due.length}`)
  } catch (error) {
    // A warning email is not worth failing the sweep that expires offers and
    // erases files; the next tick retries.
    logger.warn(`QUOTE_EXPIRING_WARNINGS_FAILED ${errorLine(error)}`)
  }
}
