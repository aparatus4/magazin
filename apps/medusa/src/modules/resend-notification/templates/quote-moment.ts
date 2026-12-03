import {
  QUOTE_ID_PATTERN,
  type QuoteEmailMoment,
} from "../../../lib/quotes/notifications/policy"
import {
  escapeHtml,
  renderLayout,
  type EmailTemplate,
  type TemplateBrand,
  type TemplateData,
} from "./layout"

/**
 * The seven quote emails (§9.7 item 2578), one renderer per moment.
 *
 * The template reads exactly two data fields — `quote_id` and `account_url` —
 * so nothing else can reach an inbox even if the subscriber passes more: no
 * model, no object key, no signed URL, no price. Both fields are validated,
 * not merely escaped, and the URL must be the authenticated account page this
 * moment is allowed to link to.
 *
 * Copy is Romanian, like the commission emails: ro is the default locale and
 * the account UI is not translated per-request in an email.
 */

type QuoteMomentCopy = {
  subject: string
  heading: string
  paragraphs: string[]
  cta: string
}

export const QUOTE_MOMENT_COPY: Record<QuoteEmailMoment, QuoteMomentCopy> = {
  received: {
    subject: "Am primit cererea ta de tipar 3D",
    heading: "Cererea ta a ajuns la studio.",
    paragraphs: [
      "Verificăm fișierul încărcat: formatul, dimensiunile și dacă poate fi tipărit ca o singură piesă.",
      "Îți scriem din nou când analiza este gata.",
    ],
    cta: "Mergi la cont",
  },
  analysis_ready: {
    subject: "Am analizat fișierul tău",
    heading: "Fișierul poate fi tipărit.",
    paragraphs: [
      "Geometria a trecut verificările: este închisă, în limitele de dimensiune și fără erori de topologie.",
      "Urmează prețul. Îl primești în cont, cu defalcarea pe material și timp de mașină.",
    ],
    cta: "Vezi cererea",
  },
  manual_review: {
    subject: "Fișierul tău are nevoie de o verificare",
    heading: "Un om se uită la fișierul tău.",
    paragraphs: [
      "Analiza automată nu poate decide singură pentru acest model: poate avea o scală neclară, pereți subțiri sau mai multe componente.",
      "Nu îl modificăm noi fără acordul tău. Revenim cu întrebări sau cu o estimare manuală.",
    ],
    cta: "Vezi cererea",
  },
  quote_sent: {
    subject: "Estimarea ta este gata",
    heading: "Am pregătit estimarea.",
    paragraphs: [
      "Prețul include materialul, timpul de mașină și finisajul ales, pentru cantitatea cerută.",
      "Oferta este valabilă până la data afișată în cont. O poți accepta de acolo, iar comanda pornește imediat.",
    ],
    cta: "Vezi estimarea",
  },
  expiring: {
    subject: "Oferta ta expiră în curând",
    heading: "Mai sunt câteva zile.",
    paragraphs: [
      "Prețul estimat este valabil doar pentru perioada afișată în cont.",
      "Dacă vrei să mergi mai departe, acceptă oferta. După expirare o putem recalcula, dar prețul se poate schimba.",
    ],
    cta: "Deschide oferta",
  },
  accepted: {
    subject: "Am înregistrat acceptarea",
    heading: "Oferta a fost acceptată.",
    paragraphs: [
      "Comanda ta intră în lucru cu configurația și prețul acceptate.",
      "Îți scriem din nou când piesa este gata de expediere.",
    ],
    cta: "Vezi comanda",
  },
  rejected: {
    subject: "Fișierul nu poate fi tipărit ca atare",
    heading: "Nu putem porni producția pentru acest fișier.",
    paragraphs: [
      "Motivul este afișat în cont. Cel mai des este vorba de o geometrie deschisă, o scală greșită sau un fișier corupt.",
      "Poți încărca un fișier nou din aceeași cerere, fără să o iei de la capăt.",
    ],
    cta: "Vezi motivul",
  },
}

function readQuoteId(data: TemplateData): string {
  const raw = data.quote_id
  if (typeof raw !== "string" || !QUOTE_ID_PATTERN.test(raw)) {
    throw new Error("data.quote_id must be a Medusa quote id.")
  }
  return raw
}

/** Must be an absolute http(s) URL ending at the account root this app owns. */
function readAccountUrl(data: TemplateData): string {
  const raw = data.account_url
  if (typeof raw !== "string" || raw.length === 0) {
    throw new Error("data.account_url is required.")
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
  if (!url.pathname.endsWith("/account")) {
    throw new Error("data.account_url must point at the account page.")
  }
  return url.toString()
}

export function renderQuoteMomentTemplate(
  moment: QuoteEmailMoment,
): (data: TemplateData, brand: TemplateBrand) => EmailTemplate {
  return (data, brand) => {
    const quoteId = readQuoteId(data)
    const accountUrl = readAccountUrl(data)
    const copy = QUOTE_MOMENT_COPY[moment]
    const safeQuoteId = escapeHtml(quoteId)
    const safeAccountUrl = escapeHtml(accountUrl)
    const safeCta = escapeHtml(copy.cta)
    const safeHeading = escapeHtml(copy.heading)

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
          <td style="padding:18px 20px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.6;color:#6f6759;letter-spacing:0.08em;text-transform:uppercase;">Referință cerere</td>
        </tr>
        <tr>
          <td style="padding:0 20px 18px 20px;font-family:'Courier New',Courier,monospace;font-size:14px;line-height:1.5;color:#1c1b18;word-break:break-all;">${safeQuoteId}</td>
        </tr>
      </table>
      <p style="margin:0;font-size:14px;color:#6f6759;">Deschide contul pentru detalii. Dacă ai nevoie de ceva, răspunde la acest email.</p>
    `

    const text = [
      brand.storeName,
      "",
      copy.heading,
      "",
      ...copy.paragraphs.flatMap((paragraph) => [paragraph, ""]),
      `${copy.cta}: ${accountUrl}`,
      "",
      `Referință cerere: ${quoteId}`,
      "",
      "Aceasta este o notificare tranzacțională despre cererea ta.",
    ].join("\n")

    return {
      subject: copy.subject,
      html: renderLayout(brand, copy.subject, copy.heading, contentHtml),
      text,
    }
  }
}
