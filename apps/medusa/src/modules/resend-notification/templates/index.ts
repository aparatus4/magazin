import {
  COMMISSION_EMAIL_MOMENTS,
  COMMISSION_EMAIL_TEMPLATES,
} from "../../../lib/commissions/notifications/policy"
import {
  QUOTE_EMAIL_MOMENTS,
  QUOTE_EMAIL_TEMPLATES,
} from "../../../lib/quotes/notifications/policy"
import { renderCommissionMomentTemplate } from "./commission-moment"
import { renderOrderCreatedTemplate } from "./order-created"
import { renderReviewRequestTemplate } from "./review-request"
import { renderQuoteMomentTemplate } from "./quote-moment"
import type { EmailTemplate, TemplateBrand, TemplateData } from "./layout"

type TemplateRenderer = (
  data: TemplateData,
  brand: TemplateBrand,
) => EmailTemplate

/**
 * The commission templates are registered from the moment table itself, so a
 * moment with no template name (or a name with no renderer) cannot exist: the
 * verifier asserts the reverse direction too — every registered commission
 * template name belongs to a known moment.
 */
const commissionTemplates: Record<string, TemplateRenderer> = Object.fromEntries(
  COMMISSION_EMAIL_MOMENTS.map((moment) => [
    COMMISSION_EMAIL_TEMPLATES[moment],
    renderCommissionMomentTemplate(moment),
  ]),
)

/**
 * The quote templates are registered from their own moment table, for the same
 * reason: a moment with no template, or a template with no renderer, cannot
 * exist unnoticed.
 */
const quoteTemplates: Record<string, TemplateRenderer> = Object.fromEntries(
  QUOTE_EMAIL_MOMENTS.map((moment) => [
    QUOTE_EMAIL_TEMPLATES[moment],
    renderQuoteMomentTemplate(moment),
  ]),
)

const templates: Record<string, TemplateRenderer> = {
  "order-created-template": renderOrderCreatedTemplate,
  "review-request-template": renderReviewRequestTemplate,
  ...commissionTemplates,
  ...quoteTemplates,
}

export const supportedEmailTemplates = Object.keys(templates)

export function renderEmailTemplate(
  template: string,
  data: TemplateData,
  brand: TemplateBrand,
): EmailTemplate {
  const render = templates[template]

  if (!render) {
    throw new Error(
      `No transactional email template is registered for "${template}". Supported templates: ${supportedEmailTemplates.join(", ")}.`,
    )
  }

  return render(data, brand)
}

export type { EmailTemplate, TemplateBrand, TemplateData }
