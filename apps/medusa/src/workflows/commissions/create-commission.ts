import {
  StepResponse,
  createStep,
  createWorkflow,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"
import { emitEventStep } from "@medusajs/medusa/core-flows"

import {
  CreateCommissionInputSchema,
  type CreateCommissionInput,
} from "@forma/contracts/commission"

import { resolveCommissions } from "../../lib/commissions/container"
import {
  createCommissionCustomerLink,
  dismissCommissionCustomerLink,
} from "../../lib/commissions/customer-link"
import { COMMISSION_STATUS_CHANGED_EVENT } from "../../lib/commissions/notifications/policy"
import { isSupportedSourcePhotoConsentVersion } from "../../config/commission-consent"
import type {
  CommissionActor,
  CommissionRow,
} from "../../modules/commissions/service"

export type CreateCommissionWorkflowInput = CreateCommissionInput & {
  /** Derived from `req.auth_context.actor_id`; never accepted from the body. */
  owner_customer_id: string
  actor: CommissionActor
}

const validateBriefStep = createStep(
  "validate-commission-brief",
  async (input: CreateCommissionWorkflowInput) => {
    if (!input.owner_customer_id) {
      throw new MedusaError(
        MedusaError.Types.UNAUTHORIZED,
        "A signed-in customer is required to start a commission"
      )
    }
    if (input.actor.kind !== "customer" || input.actor.id !== input.owner_customer_id) {
      throw new MedusaError(
        MedusaError.Types.UNAUTHORIZED,
        "Commission owner must match the authenticated actor"
      )
    }

    const parsed = CreateCommissionInputSchema.safeParse({
      subject_type: input.subject_type,
      style_key: input.style_key,
      size_key: input.size_key,
      finish_key: input.finish_key,
      plinth_key: input.plinth_key,
      gift_note: input.gift_note,
      requested_deadline: input.requested_deadline,
      source_photo_consent: input.source_photo_consent,
      analytics_id: input.analytics_id,
    })
    if (!parsed.success) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Invalid commission brief: ${parsed.error.issues
          .map((issue) => `${issue.path.join(".")} ${issue.message}`)
          .join("; ")}`
      )
    }

    // The version names the words the customer actually read. An unknown one is
    // a stale form or a copy change that shipped on one side only; refusing it
    // keeps the record answerable (§9.6, D-35).
    if (!isSupportedSourcePhotoConsentVersion(parsed.data.source_photo_consent.consent_version)) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "CONSENT_VERSION_UNSUPPORTED")
    }

    return new StepResponse(parsed.data)
  }
)

const createCommissionStep = createStep(
  "create-commission",
  async (input: CreateCommissionWorkflowInput, { container }) => {
    const service = resolveCommissions(container)

    const commission: CommissionRow = await service.createCommission({
      owner_customer_id: input.owner_customer_id,
      subject_type: input.subject_type,
      style_key: input.style_key,
      size_key: input.size_key,
      finish_key: input.finish_key,
      plinth_key: input.plinth_key ?? null,
      gift_note: input.gift_note ?? null,
      requested_deadline: input.requested_deadline ?? null,
      consent_version: input.source_photo_consent.consent_version,
      analytics_id: input.analytics_id ?? null,
      actor: input.actor,
    })

    // §8.7.3 G2: the authorization association is written with the brief, so a
    // customer read can require exactly one link that agrees with
    // `owner_customer_id` instead of trusting the index alone.
    await createCommissionCustomerLink(
      container,
      commission.id,
      commission.owner_customer_id
    )

    return new StepResponse(commission, {
      commissionId: commission.id,
      customerId: commission.owner_customer_id,
    })
  },
  async (compensation, { container }) => {
    if (!compensation?.commissionId) return
    // A brief that failed later in the workflow has no financial record yet, so
    // the draft (and the event it wrote) is removed instead of tombstoned. The
    // service refuses once a charge exists.
    const service = resolveCommissions(container)
    if (compensation.customerId) {
      await dismissCommissionCustomerLink(
        container,
        compensation.commissionId,
        compensation.customerId
      )
    }
    await service.purgeCommissionDraft(compensation.commissionId)
  }
)

/**
 * Creates the brief in `brief_received` with `aggregate_version = 1` and
 * `proof_revision = 0`, server-side. The customer cannot set status, price or
 * ownership: the contract is strict and the owner comes from the request
 * context (§8.7.3 G2/G6).
 */
export const createCommissionWorkflow = createWorkflow(
  "create-commission",
  (input: CreateCommissionWorkflowInput) => {
    validateBriefStep(input)
    const commission = createCommissionStep(input)

    // The "we have your brief" email. `emitEventStep` releases the event only
    // after this workflow commits, so a compensated draft never announces
    // itself (§9.6).
    const statusEvent = transform({ commission }, ({ commission }) => ({
      commission_id: commission.id,
      from_status: null,
      to_status: "brief_received",
      revision: commission.aggregate_version,
    }))
    emitEventStep({ eventName: COMMISSION_STATUS_CHANGED_EVENT, data: statusEvent })

    return new WorkflowResponse(commission)
  }
)

export default createCommissionWorkflow
