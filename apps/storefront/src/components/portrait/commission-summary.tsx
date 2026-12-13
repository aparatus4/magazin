import { ArrowUpRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import type { CommissionDto } from "@forma/contracts/commission";
import { Link } from "@/i18n/navigation";
import { formatRon } from "@/lib/currency/display";
import {
  chargeSettled,
  commissionCustomerActions,
  commissionJourneyStep,
  commissionStatusKey,
  commissionStatusTone,
  findCharge,
} from "@/lib/commissions/policy";

/**
 * The brief, the price and the payment state of one commission.
 *
 * A Server Component: everything here is a projection of the DTO, and the only
 * interactive part of the page (proof answers, card payment) is a separate
 * island. Nothing in this file can be reached from the browser's module graph.
 */

export interface CommissionSummaryProps {
  commission: CommissionDto;
  locale: string;
}

function optionKey(group: string, value: string | null): string | null {
  return value ? `option_${group}_${value}` : null;
}

export async function CommissionSummary({ commission, locale }: CommissionSummaryProps) {
  const t = await getTranslations({ locale, namespace: "Commissions" });
  const optionLabel = (group: string, value: string | null): string => {
    const key = optionKey(group, value);
    if (!key) return t("optionNone");
    return t.has(key) ? t(key) : value ?? "";
  };
  const pricing = commission.pricing;
  const actions = commissionCustomerActions(commission);
  const step = commissionJourneyStep(commission.status);
  const deposit = findCharge(commission.charges, "deposit");
  const balance = findCharge(commission.charges, "balance");

  const dateFormat = new Intl.DateTimeFormat(locale === "ro" ? "ro-RO" : "en-RO", {
    dateStyle: "medium",
  });

  return (
    <section className="commission-summary" aria-labelledby="commission-summary-title">
      <div className="commission-summary__head">
        <div>
          <p className="section-label">{t("summaryLabel")}</p>
          <h2 id="commission-summary-title" className="commission-summary__title">
            {t("summaryTitle", {
              subject: optionLabel("subject", commission.subject_type),
            })}
          </h2>
        </div>
        <span className={`status-pill status-pill--${commissionStatusTone(commission.status)}`}>
          {t(commissionStatusKey(commission.status))}
        </span>
      </div>

      <dl className="commission-facts">
        <div>
          <dt>{t("factSubject")}</dt>
          <dd>{optionLabel("subject", commission.subject_type)}</dd>
        </div>
        <div>
          <dt>{t("factStyle")}</dt>
          <dd>{optionLabel("style", commission.style_key)}</dd>
        </div>
        <div>
          <dt>{t("factSize")}</dt>
          <dd>{optionLabel("size", commission.size_key)}</dd>
        </div>
        <div>
          <dt>{t("factFinish")}</dt>
          <dd>{optionLabel("finish", commission.finish_key)}</dd>
        </div>
        <div>
          <dt>{t("factPlinth")}</dt>
          <dd>{optionLabel("plinth", commission.plinth_key)}</dd>
        </div>
        <div>
          <dt>{t("factDeadline")}</dt>
          <dd>
            {commission.requested_deadline
              ? dateFormat.format(new Date(commission.requested_deadline))
              : t("noDeadline")}
          </dd>
        </div>
      </dl>

      {commission.gift_note ? (
        <div className="commission-note">
          <p className="commission-note__label">{t("giftNoteLabel")}</p>
          <p>{commission.gift_note}</p>
        </div>
      ) : null}

      <div className="commission-price">
        <p className="section-label">{t("priceLabel")}</p>
        {pricing ? (
          <>
            <p className="commission-price__total">
              {formatRon(pricing.total_minor, locale)}
            </p>
            <p className="commission-price__split">
              {t("priceSplit", {
                deposit: formatRon(pricing.deposit_minor, locale) ?? "",
                balance: formatRon(pricing.balance_minor, locale) ?? "",
              })}
            </p>
          </>
        ) : (
          <p className="commission-price__pending">{t("pricePending")}</p>
        )}

        <ul className="commission-charges">
          {(["deposit", "balance"] as const).map((purpose) => {
            const charge = purpose === "deposit" ? deposit : balance;
            return (
              <li key={purpose} className="commission-charges__row">
                <span>{purpose === "deposit" ? t("chargeDeposit") : t("chargeBalance")}</span>
                <span className="commission-charges__amount">
                  {charge ? formatRon(charge.amount_minor, locale) : "—"}
                </span>
                <span
                  className={`status-pill status-pill--${
                    charge && chargeSettled(charge) ? "done" : "neutral"
                  }`}
                >
                  {charge
                    ? t.has(`chargeState_${charge.status}`)
                      ? t(`chargeState_${charge.status}`)
                      : charge.status
                    : t("chargeNotStarted")}
                </span>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="commission-progress" aria-label={t("journeyLabel")}>
        <p className="section-label">{t("journeyLabel")}</p>
        <ol className="commission-progress__rail">
          {Array.from({ length: 11 }, (_, index) => (
            <li
              key={index}
              className={
                step === index
                  ? "commission-progress__step commission-progress__step--current"
                  : index < step
                    ? "commission-progress__step commission-progress__step--done"
                    : "commission-progress__step"
              }
            >
              <span className="commission-progress__dot" aria-hidden="true" />
              <span className="commission-progress__name">
                {t(`journey_${index}`)}
              </span>
            </li>
          ))}
        </ol>
      </div>

      {actions.canPayDeposit || actions.canPayBalance ? (
        <p className="commission-summary__hint">{t("paymentHint")}</p>
      ) : null}

      <Link className="link-arrow" href="/account/commissions">
        {t("backToList")}
        <ArrowUpRight size={13} strokeWidth={1.7} aria-hidden="true" />
      </Link>
    </section>
  );
}
