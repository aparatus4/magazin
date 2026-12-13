"use client";

import { useActionState, useState } from "react";
import {
  withdrawMarketingConsentAction,
  type MarketingConsentActionState,
} from "@/app/[locale]/(store)/actions/commissions";

/**
 * The owner's withdrawal of the promotional permission (D-39.8, customer half).
 *
 * This is not the delete-on-request control beside it. Deleting removes the
 * photograph from the commission; this only takes it out of the public gallery
 * and deletes the published copy, while the original stays where it was. The
 * two are drawn differently for that reason, and the confirmation copy says
 * which of the two this press performs.
 *
 * Two presses, then a Server Action: the browser never sees the bearer token or
 * the Medusa URL, and Medusa re-checks ownership and the Module Link before any
 * object is purged. A refusal arrives as an i18n key and is rendered as copy,
 * never as a stack or a provider message.
 */

export interface MarketingWithdrawLabels {
  /** Visible button text. */
  withdraw: string;
  /** Already-interpolated accessible name, e.g. "Withdraw front.png from the gallery". */
  label: string;
  confirmCopy: string;
  confirm: string;
  cancel: string;
  withdrawing: string;
  withdrawn: string;
  /** Failure key from the action, mapped to copy. */
  errors: Record<string, string>;
  fallback: string;
}

export interface MarketingWithdrawProps {
  commissionId: string;
  assetId: string;
  locale: string;
  labels: MarketingWithdrawLabels;
}

const IDLE: MarketingConsentActionState = { status: "idle" };

export function MarketingWithdraw({
  commissionId,
  assetId,
  locale,
  labels,
}: MarketingWithdrawProps) {
  const [state, action, pending] = useActionState(withdrawMarketingConsentAction, IDLE);
  const [confirming, setConfirming] = useState(false);

  if (state.status === "done") {
    return (
      <p className="marketing-withdraw__message" role="status">
        {labels.withdrawn}
      </p>
    );
  }

  if (!confirming) {
    return (
      <button
        type="button"
        className="marketing-withdraw__link"
        aria-label={labels.label}
        onClick={() => setConfirming(true)}
      >
        {labels.withdraw}
      </button>
    );
  }

  return (
    <form action={action} className="marketing-withdraw__confirm">
      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="commissionId" value={commissionId} />
      <input type="hidden" name="assetId" value={assetId} />

      <p className="marketing-withdraw__confirm-copy">{labels.confirmCopy}</p>
      <div className="marketing-withdraw__actions">
        <button className="btn btn--dark btn--small" type="submit" disabled={pending}>
          {pending ? labels.withdrawing : labels.confirm}
        </button>
        <button
          className="btn btn--light btn--small"
          type="button"
          disabled={pending}
          onClick={() => setConfirming(false)}
        >
          {labels.cancel}
        </button>
      </div>
      {state.status === "error" ? (
        <p className="marketing-withdraw__message" role="alert">
          {labels.errors[state.key] ?? labels.fallback}
        </p>
      ) : null}
    </form>
  );
}
