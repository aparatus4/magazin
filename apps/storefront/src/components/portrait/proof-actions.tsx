"use client";

import { useActionState } from "react";
import {
  approveProofAction,
  requestProofChangesAction,
  type ProofActionState,
} from "@/app/[locale]/(store)/actions/commissions";

/**
 * The two things a customer can say about a proof: yes, or what to change.
 *
 * A Client Component for one reason — the pending state and the inline refusal —
 * and it is the only interactive part of the proof area. Both forms carry the
 * commission's optimistic tokens (`aggregate_version`, `proof_revision`) so a
 * decision on a proof the studio has since replaced is refused instead of
 * applied to the wrong one.
 */

export interface ProofActionLabels {
  title: string;
  approveTitle: string;
  approveCopy: string;
  approve: string;
  approving: string;
  changesTitle: string;
  changesCopy: string;
  messageLabel: string;
  messagePlaceholder: string;
  requestChanges: string;
  sending: string;
  approved: string;
  changesSent: string;
  errors: Record<string, string>;
  fallback: string;
}

export interface ProofActionsProps {
  commissionId: string;
  expectedAggregateVersion: number;
  proofRevision: number;
  locale: string;
  labels: ProofActionLabels;
}

const IDLE: ProofActionState = { status: "idle" };

function messageFor(state: ProofActionState, labels: ProofActionLabels): string | null {
  if (state.status === "error") return labels.errors[state.key] ?? labels.fallback;
  if (state.status === "done") {
    return state.key === "approved" ? labels.approved : labels.changesSent;
  }
  return null;
}

export function ProofActions({
  commissionId,
  expectedAggregateVersion,
  proofRevision,
  locale,
  labels,
}: ProofActionsProps) {
  const [approveState, approve, approving] = useActionState(approveProofAction, IDLE);
  const [changesState, sendChanges, sending] = useActionState(
    requestProofChangesAction,
    IDLE,
  );

  const approveMessage = messageFor(approveState, labels);
  const changesMessage = messageFor(changesState, labels);

  return (
    <section className="proof-actions" aria-labelledby="proof-actions-title">
      <p className="section-label">{labels.title}</p>
      <h2 id="proof-actions-title" className="proof-actions__title">
        {labels.approveCopy}
      </h2>

      <div className="proof-actions__grid">
        <form action={approve} className="proof-actions__card">
          <input type="hidden" name="locale" value={locale} />
          <input type="hidden" name="commissionId" value={commissionId} />
          <input
            type="hidden"
            name="expectedAggregateVersion"
            value={expectedAggregateVersion}
          />
          <input type="hidden" name="proofRevision" value={proofRevision} />

          <h3>{labels.approveTitle}</h3>
          <p>{labels.approveCopy}</p>
          <button className="btn btn--dark btn--small" type="submit" disabled={approving}>
            {approving ? labels.approving : labels.approve}
          </button>
          {approveMessage ? (
            <p
              className="proof-actions__message"
              role={approveState.status === "error" ? "alert" : "status"}
            >
              {approveMessage}
            </p>
          ) : null}
        </form>

        <form action={sendChanges} className="proof-actions__card">
          <input type="hidden" name="locale" value={locale} />
          <input type="hidden" name="commissionId" value={commissionId} />
          <input
            type="hidden"
            name="expectedAggregateVersion"
            value={expectedAggregateVersion}
          />
          <input type="hidden" name="proofRevision" value={proofRevision} />

          <h3>{labels.changesTitle}</h3>
          <p>{labels.changesCopy}</p>
          <label className="field" htmlFor="proof-changes-message">
            <span>{labels.messageLabel}</span>
            <textarea
              id="proof-changes-message"
              name="message"
              rows={4}
              maxLength={1000}
              required
              placeholder={labels.messagePlaceholder}
            />
          </label>
          <button className="btn btn--light btn--small" type="submit" disabled={sending}>
            {sending ? labels.sending : labels.requestChanges}
          </button>
          {changesMessage ? (
            <p
              className="proof-actions__message"
              role={changesState.status === "error" ? "alert" : "status"}
            >
              {changesMessage}
            </p>
          ) : null}
        </form>
      </div>
    </section>
  );
}
