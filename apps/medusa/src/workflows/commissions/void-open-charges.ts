import {
  StepResponse,
  createStep,
} from "@medusajs/framework/workflows-sdk"
import {
  ContainerRegistrationKeys,
  Modules,
} from "@medusajs/framework/utils"

import { resolveCommissions } from "../../lib/commissions/container"
import {
  VOIDABLE_CHARGE_STATUSES,
  type CommissionActor,
} from "../../modules/commissions/service"

export type VoidOpenCommissionChargesInput = {
  commission_id: string
  /** The transition that just committed; only `cancelled` voids. */
  to_status: string
  actor: CommissionActor
}

type PaymentRow = { id?: string; captured_at?: string | Date | null }

type PaymentService = {
  cancelPayment: (id: string) => Promise<unknown>
  updatePaymentCollections: (
    selector: { id: string },
    update: { status: string }
  ) => Promise<unknown>
}

type QueryService = {
  graph: (input: {
    entity: string
    fields: string[]
    filters: Record<string, unknown>
  }) => Promise<{ data: unknown[] }>
}

/**
 * D-5: cancellation voids every charge that never captured money.
 *
 * Runs after the cancellation itself has committed. This mirrors Medusa's own
 * `cancelPaymentCollectionWorkflow` (not exported by 2.23.1's
 * `@medusajs/medusa/core-flows`): uncaptured payments are cancelled at the
 * provider, the collection is marked `canceled`, and then the charge row is
 * CAS'd to `canceled` with an audit event. A captured payment inside the
 * collection is left alone and the collection is not touched — refunding a
 * captured charge is a separate finance action under the same policy.
 *
 * A per-charge failure is logged by id and does not abort the others or the
 * already-committed cancellation; the charge stays visible on the board.
 */
export const voidOpenCommissionChargesStep = createStep(
  "void-open-commission-charges",
  async (input: VoidOpenCommissionChargesInput, { container }) => {
    if (input.to_status !== "cancelled") {
      return new StepResponse({ voided: [] as string[], failed: [] as string[] })
    }

    const service = resolveCommissions(container)
    const logger = container.resolve(
      ContainerRegistrationKeys.LOGGER
    ) as { info: (message: string) => void; error: (message: string) => void }
    const query = container.resolve(ContainerRegistrationKeys.QUERY) as QueryService
    const payments = container.resolve(Modules.PAYMENT) as PaymentService

    const charges = await service.listChargesFor(input.commission_id)
    const voided: string[] = []
    const failed: string[] = []

    for (const charge of charges) {
      if (
        !(VOIDABLE_CHARGE_STATUSES as readonly string[]).includes(charge.status)
      ) {
        continue
      }

      try {
        if (charge.payment_collection_id) {
          const { data } = await query.graph({
            entity: "payment_collection",
            fields: ["id", "status", "captured_amount", "payments.id", "payments.captured_at"],
            filters: { id: charge.payment_collection_id },
          })
          const collection = data[0] as
            | {
                status?: string
                captured_amount?: number
                payments?: PaymentRow[]
              }
            | undefined

          if (collection && collection.status !== "canceled") {
            const uncaptured = (collection.payments ?? []).filter(
              (payment): payment is PaymentRow & { id: string } =>
                typeof payment.id === "string" && !payment.captured_at
            )
            for (const payment of uncaptured) {
              await payments.cancelPayment(payment.id)
            }
            // Mirrors Medusa: only a collection with no capture becomes
            // `canceled`; a partially captured one keeps its captured amount.
            if (!(collection.captured_amount && collection.captured_amount > 0)) {
              await payments.updatePaymentCollections(
                { id: charge.payment_collection_id },
                { status: "canceled" }
              )
            }
          }
        }

        const result = await service.voidOpenCharge({
          charge_id: charge.id,
          expected_status: charge.status,
          actor: input.actor,
        })
        if (!result.alreadyVoided) {
          voided.push(result.charge.id)
          logger.info(
            `commission ${input.commission_id}: voided ${charge.purpose} charge ${charge.id}`
          )
        }
      } catch (error) {
        failed.push(charge.id)
        logger.error(
          `commission ${input.commission_id}: could not void ${charge.purpose} charge ${charge.id} — ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }

    return new StepResponse({ voided, failed })
  }
)

export default voidOpenCommissionChargesStep
