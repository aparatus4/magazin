import {
  escapeHtml,
  renderLayout,
  type EmailTemplate,
  type TemplateBrand,
  type TemplateData,
} from "./layout"

/**
 * The review-request email (§9.8 item 11).
 *
 * Sent once per order, after a shipment exists, and it links to the account page
 * where the form decides for itself whether a review is possible — so an order
 * with one shipped line item and one still in production asks once and shows one
 * form. The copy says the review appears after publication, because it does: the
 * row is `pending` until staff publish it, and a "your review is live" promise
 * here would be a lie for the minutes or days in between.
 */

const readString = (data: TemplateData, key: string, max: number): string => {
  const value = typeof data[key] === "string" ? (data[key] as string).trim() : ""
  if (!value) throw new Error(`The "review-request-template" email requires data.${key}.`)
  if (value.length > max) throw new Error(`The "review-request-template" email refused a long ${key}.`)
  return value
}

export function renderReviewRequestTemplate(
  data: TemplateData,
  brand: TemplateBrand,
): EmailTemplate {
  const orderRef = readString(data, "order_ref", 64)
  const reviewUrl = readString(data, "review_url", 512)

  const subject = `Cum ți se pare comanda ${orderRef}?`

  const safeRef = escapeHtml(orderRef)
  const safeUrl = escapeHtml(reviewUrl)

  const contentHtml = `
    <p style="margin:0 0 16px 0;">Bună,</p>
    <p style="margin:0 0 20px 0;">Comanda ta a plecat din atelier. Dacă ai deschis-o deja, ne-ar ajuta să aflăm cum ți se pare.</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2eee5;border:1px solid #ddd5c6;margin:0 0 20px 0;">
      <tr>
        <td style="padding:18px 20px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.6;color:#6f6759;letter-spacing:0.08em;text-transform:uppercase;">Referință comandă</td>
      </tr>
      <tr>
        <td style="padding:0 20px 18px 20px;font-family:'Courier New',Courier,monospace;font-size:14px;line-height:1.5;color:#1c1b18;word-break:break-all;">${safeRef}</td>
      </tr>
    </table>
    <p style="margin:0 0 24px 0;">
      <a href="${safeUrl}" style="display:inline-block;background:#1c1b18;color:#f7f3ea;text-decoration:none;padding:12px 20px;font-family:Arial,Helvetica,sans-serif;font-size:14px;">Scrie o recenzie</a>
    </p>
    <p style="margin:0 0 16px 0;">Recenzia se scrie din cont, doar pentru comenzile livrate, și apare pe site după ce o publicăm.</p>
    <p style="margin:0;">Mulțumim că ai ales atelierul.</p>
  `

  const text = [
    brand.storeName,
    "",
    "Comanda ta a plecat din atelier.",
    "",
    `Referință comandă: ${orderRef}`,
    "",
    `Scrie o recenzie: ${reviewUrl}`,
    "",
    "Recenzia se scrie din cont, doar pentru comenzile livrate, și apare pe site după ce o publicăm.",
    "",
    "Aceasta este o notificare tranzacțională.",
  ].join("\n")

  return {
    subject,
    html: renderLayout(brand, subject, "Cum ți se pare comanda?", contentHtml),
    text,
  }
}
