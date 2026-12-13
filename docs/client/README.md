# Client hand-off documents (RO)

Two documents, one purpose: tell the studio what to pay for, what it costs, and
what we need back before launch.

| File | Pages | Role |
| --- | --- | --- |
| `ghid-lansare-RO.md` / `.pdf` / `.docx` | 3 | **The one to send.** What they buy, from where, how much **per service for a year** in lei and euro, what it is used for, **what to select and what not to select at checkout**, how they log in, and the ten things we need from them. |
| `ghid-detaliat-RO.md` / `.pdf` / `.docx` | 15 | Reference annex. Same ground plus the reasoning per item, the legal checklist, the glossary and the FAQ. Send only if they ask for detail. |

Both are generated from the Markdown with `scripts/build-client-guide.py`:

```bash
python scripts/build-client-guide.py docs/client/ghid-lansare-RO.md \
  docs/client/ghid-lansare-RO.docx "FORMA · Ce cumperi și cât costă"
soffice --headless --convert-to pdf --outdir docs/client \
  docs/client/ghid-lansare-RO.docx
```

The builder needs `python-docx` and LibreOffice. It supports the Markdown subset
used here: `#`/`##`/`###`/`####` headings, pipe tables, `- ` bullets,
`- [ ]` checkboxes, `N. ` numbered lines, `**bold**`, `*italic*`, `` `code` ``,
`---` rules and `[[PAGE]]` page breaks. The third argument is the running
header.

## What changed from the long version

The client does not create accounts. We hand over one Google account; they log
into Cloudflare, PidginHost and Stripe with it. The shop's domain and contact
address use that same Google address, so no mailbox subscription is needed and
the `cutie poștală` line disappeared from the cost tables.

Consequence to keep in mind: order email is sent from `comenzi@<domain>` through
Resend, so it must carry a `Reply-To` pointing at the Google address, otherwise
customer replies bounce.

## Numbers and their sources

Prices are the public list prices on 2026-12-05:

- PidginHost CloudV 1 €4 / CloudV 2 €8 per month, public IPv4 €3 per month,
  hourly billing capped at the monthly price, 21 % VAT shown per invoice line.
- Stripe Romania: 1.5 % + 1 RON standard EEA cards, 2.8 % + 1 RON premium,
  up to 3.15 % + 1 RON outside the EEA, 2 RON minimum fee.
- Resend free tier 3,000 emails/month (100/day); Cloudflare R2 free 10 GB then
  $0.015/GB-month; Cloudflare plan free.
- `.ro` domain: RoTLD list price €12 + VAT per year; registrars sell from about
  €7.90.
- RON conversions use 5.3496 RON/EUR (BNR reference, 2026-12-04) and are marked
  approximate.

Monthly with two servers and the public IP: €15 ≈ 80 lei; with the domain
amortised, ~87 lei. A year: €180 + €14.52 ≈ 1,040 lei. Three months: €45 +
€14.52 ≈ 320 lei. A non-VAT payer adds 21 %.

Every studio-owned number stays blank (final prices, VAT status, shipping
rates, retention periods). The quote engine's own questionnaire is
`docs/pricing/chestionar-preturi-RO.md`.
