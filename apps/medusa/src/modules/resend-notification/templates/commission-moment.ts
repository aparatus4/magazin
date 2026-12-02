import {
  COMMISSION_ID_PATTERN,
  type CommissionEmailMoment,
} from "../../../lib/commissions/notifications/policy"
import {
  escapeHtml,
  renderLayout,
  type EmailTemplate,
  type TemplateBrand,
  type TemplateData,
} from "./layout"

/**
 * The nine commission emails, one renderer per moment.
 *
 * The template reads exactly two data fields — `commission_id` and
 * `account_url` — so nothing else can reach an inbox even if the subscriber
 * passes more: no photo, no object key, no signed URL, no price (§9.6, §8.7.3
 * I9). Both fields are validated, not merely escaped.
 */

type CommissionMomentCopy = {
  subject: string
  heading: string
  paragraphs: string[]
  cta: string
  /** Shown as the reference row under the CTA. */
  referenceLabel: string
}

export const COMMISSION_MOMENT_COPY: Record<CommissionEmailMoment, CommissionMomentCopy> = {
  brief_received: {
    subject: "Am primit cererea ta pentru un portret",
    heading: "Cererea ta a ajuns la studio.",
    paragraphs: [
      "Un artist citește acum fotografiile și detaliile pe care ni le-ai trimis.",
      "Revenim cu o estimare de preț și cu pașii următori. Nu începem lucrul înainte să confirmi estimarea.",
    ],
    cta: "Vezi comisia",
    referenceLabel: "Referință comisie",
  },
  quote_ready: {
    subject: "Estimarea pentru portretul tău este gata",
    heading: "Am pregătit estimarea.",
    paragraphs: [
      "În contul tău vezi defalcarea: mărime, finisaj, suport și termenul de lucru.",
      "Dacă totul este în regulă, poți plăti avansul din aceeași pagină, iar artistul începe sculptura.",
    ],
    cta: "Vezi estimarea",
    referenceLabel: "Referință comisie",
  },
  deposit_captured: {
    subject: "Am primit avansul pentru portret",
    heading: "Avansul a fost înregistrat.",
    paragraphs: [
      "Artistul începe lucrul la portret.",
      "Îți scriem din nou când prima previzualizare este gata, ca să o poți aproba sau să ceri modificări.",
    ],
    cta: "Vezi comisia",
    referenceLabel: "Referință comisie",
  },
  proof_ready: {
    subject: "Prima previzualizare a portretului este gata",
    heading: "Previzualizarea este disponibilă în cont.",
    paragraphs: [
      "Deschide comisia din contul tău ca să vezi previzualizarea și stadiul lucrării.",
      "Poți aproba previzualizarea sau cere un set de modificări, cu observațiile tale.",
    ],
    cta: "Vezi previzualizarea",
    referenceLabel: "Referință comisie",
  },
  changes_requested: {
    subject: "Am notat modificările cerute",
    heading: "Observațiile tale au ajuns la artist.",
    paragraphs: [
      "Revenim cu o previzualizare revizuită, în același cont.",
      "Nu este nevoie să ne scrii separat: tot ce ține de portret se vede în pagina comisiei.",
    ],
    cta: "Vezi comisia",
    referenceLabel: "Referință comisie",
  },
  approval_recorded: {
    subject: "Previzualizarea a fost aprobată",
    heading: "Mulțumim, aprobarea este notată.",
    paragraphs: [
      "Portretul intră la printare, apoi la finisare manuală.",
      "Îți scriem la fiecare pas important, până la expediere.",
    ],
    cta: "Vezi comisia",
    referenceLabel: "Referință comisie",
  },
  printing: {
    subject: "Portretul tău intră la printare",
    heading: "Am început printarea.",
    paragraphs: [
      "După printare urmează finisarea manuală și controlul de calitate.",
      "Termenul estimat rămâne cel din pagina comisiei; îți scriem dacă apare orice întârziere.",
    ],
    cta: "Vezi comisia",
    referenceLabel: "Referință comisie",
  },
  shipped: {
    subject: "Portretul tău a plecat",
    heading: "Comanda a fost expediată.",
    paragraphs: [
      "Curierul te contactează pentru livrare, la adresa din comandă.",
      "Dacă ceva nu arată cum trebuie la sosire, scrie-ne din pagina comenzii.",
    ],
    cta: "Vezi comisia",
    referenceLabel: "Referință comisie",
  },
  balance_checkout: {
    subject: "A mai rămas soldul pentru portret",
    heading: "Portretul este aproape gata.",
    paragraphs: [
      "Poți plăti soldul din contul tău, ca să pregătim expedierea.",
      "Suma și defalcarea sunt cele din estimarea pe care ai aprobat-o.",
    ],
    cta: "Plătește soldul",
    referenceLabel: "Referință comisie",
  },
}

const MAX_ACCOUNT_URL_LENGTH = 2048

const readCommissionId = (data: TemplateData): string => {
  const value = typeof data.commission_id === "string" ? data.commission_id.trim() : ""

  if (!COMMISSION_ID_PATTERN.test(value)) {
    throw new Error(
      'The commission email requires data.commission_id (an opaque commission id).',
    )
  }

  return value
}

/**
 * The account link, validated as an absolute http(s) URL on the account path.
 *
 * A relative, `javascript:` or foreign host would either dead-end the customer
 * or leak into a mail client as an active link, so anything unexpected fails
 * the render instead of shipping.
 */
const readAccountUrl = (data: TemplateData, commissionId: string): string => {
  const raw = typeof data.account_url === "string" ? data.account_url.trim() : ""

  if (!raw || raw.length > MAX_ACCOUNT_URL_LENGTH) {
    throw new Error("The commission email requires data.account_url.")
  }

  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error("data.account_url must be an absolute URL.")
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("data.account_url must be http(s).")
  }

  const expectedSuffix = `/account/commissions/${encodeURIComponent(commissionId)}`
  if (!url.pathname.endsWith(expectedSuffix)) {
    throw new Error("data.account_url must point at this commission's account page.")
  }

  return url.toString()
}

export function renderCommissionMomentTemplate(
  moment: CommissionEmailMoment,
): (data: TemplateData, brand: TemplateBrand) => EmailTemplate {
  return (data, brand) => {
    const commissionId = readCommissionId(data)
    const accountUrl = readAccountUrl(data, commissionId)
    const copy = COMMISSION_MOMENT_COPY[moment]
    const safeCommissionId = escapeHtml(commissionId)
    const safeAccountUrl = escapeHtml(accountUrl)
    const safeCta = escapeHtml(copy.cta)
    const safeHeading = escapeHtml(copy.heading)
    const safeLabel = escapeHtml(copy.referenceLabel)

    const contentHtml = `
      <p style="margin:0 0 16px 0;">Bună,</p>
      <p style="margin:0 0 18px 0;">${safeHeading}</p>
      ${copy.paragraphs
        .map((paragraph) => `<p style="margin:0 0 16px 0;">${escapeHtml(paragraph)}</p>`)
        .join("\n      ")}
      <p style="margin:26px 0 22px 0;">
        <a href="${safeAccountUrl}" style="display:inline-block;padding:12px 22px;background:#1c1b18;color:#fffdf8;text-decoration:none;font-family:Arial,Helvetica,sans-serif;font-size:13px;letter-spacing:0.08em;text-transform:uppercase;">${safeCta}</a>
      </p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2eee5;border:1px solid #ddd5c6;margin:0 0 16px 0;">
        <tr>
          <td style="padding:18px 20px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.6;color:#6f6759;letter-spacing:0.08em;text-transform:uppercase;">${safeLabel}</td>
        </tr>
        <tr>
          <td style="padding:0 20px 18px 20px;font-family:'Courier New',Courier,monospace;font-size:14px;line-height:1.5;color:#1c1b18;word-break:break-all;">${safeCommissionId}</td>
        </tr>
      </table>
      <p style="margin:0;font-size:14px;color:#6f6759;">Dacă ai nevoie de ceva, răspunde la acest email sau scrie-ne din cont.</p>
    `

    const text = [
      brand.storeName,
      "",
      copy.heading,
      "",
      ...copy.paragraphs.flatMap((paragraph) => [paragraph, ""]),
      `${copy.cta}: ${accountUrl}`,
      "",
      `${copy.referenceLabel}: ${commissionId}`,
      "",
      "Aceasta este o notificare transactională despre comisia ta.",
    ].join("\n")

    return {
      subject: copy.subject,
      html: renderLayout(brand, copy.subject, copy.heading, contentHtml),
      text,
    }
  }
}
