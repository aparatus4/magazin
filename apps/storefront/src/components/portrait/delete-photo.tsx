"use client";

import { useActionState, useState } from "react";
import {
  deletePhotoAction,
  type PhotoActionState,
} from "@/app/[locale]/(store)/actions/commissions";

/**
 * The customer's "delete this photograph" control (§9.6 item 2357, D-35).
 *
 * Two presses, because the deletion is immediate and cannot be undone: the
 * first opens an inline confirmation that says exactly that, the second sends
 * the request. The request is a Server Action, so the browser never sees the
 * bearer token or the Medusa URL, and Medusa re-checks ownership and the Module
 * Link before any object is removed.
 *
 * Success is rendered in place of the control; the page is revalidated by the
 * action, so the next render lists one photograph fewer.
 */

export interface DeletePhotoLabels {
  /** Visible button text. */
  delete: string;
  /** Already-interpolated accessible name, e.g. "Delete photograph front.png". */
  label: string;
  confirmCopy: string;
  confirm: string;
  cancel: string;
  deleting: string;
  deleted: string;
  error: string;
}

export interface DeletePhotoButtonProps {
  commissionId: string;
  assetId: string;
  locale: string;
  labels: DeletePhotoLabels;
}

const IDLE: PhotoActionState = { status: "idle" };

export function DeletePhotoButton({
  commissionId,
  assetId,
  locale,
  labels,
}: DeletePhotoButtonProps) {
  const [state, action, pending] = useActionState(deletePhotoAction, IDLE);
  const [confirming, setConfirming] = useState(false);

  if (state.status === "done") {
    return (
      <p className="photo-delete__message" role="status">
        {labels.deleted}
      </p>
    );
  }

  if (!confirming) {
    return (
      <button
        type="button"
        className="photo-delete__link"
        aria-label={labels.label}
        onClick={() => setConfirming(true)}
      >
        {labels.delete}
      </button>
    );
  }

  return (
    <form action={action} className="photo-delete__confirm">
      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="commissionId" value={commissionId} />
      <input type="hidden" name="assetId" value={assetId} />

      <p className="photo-delete__confirm-copy">{labels.confirmCopy}</p>
      <div className="photo-delete__actions">
        <button className="btn btn--dark btn--small" type="submit" disabled={pending}>
          {pending ? labels.deleting : labels.confirm}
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
        <p className="photo-delete__message" role="alert">
          {labels.error}
        </p>
      ) : null}
    </form>
  );
}
