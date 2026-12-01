import { getTranslations } from "next-intl/server";
import type { CommissionAssetDto, CommissionDto } from "@forma/contracts/commission";
import { currentProofAsset, sourcePhotoAssets } from "@/lib/commissions/policy";

/**
 * The proof the studio has sent, and the photographs the customer provided.
 *
 * Delivery of the private image is decision D-1 (proxy versus short-lived signed
 * redirect), which is still open and additionally needs the private buckets this
 * checkout does not have. The component therefore renders the proof's metadata
 * today and takes an optional `previewUrl`: the day the delivery route lands it
 * is the only prop that changes, and no page has to be rewritten.
 */

export interface ProofViewerProps {
  commission: CommissionDto;
  locale: string;
  /** Absent until private asset delivery is decided and configured (D-1). */
  previewUrl?: string | null;
}

const assetStateKeys: Record<string, string> = {
  intent: "assetStateIntent",
  uploaded: "assetStateUploaded",
  quarantined: "assetStateQuarantined",
  processing: "assetStateProcessing",
  available: "assetStateAvailable",
  rejected: "assetStateRejected",
  deleted: "assetStateDeleted",
  expired: "assetStateExpired",
};

export async function ProofViewer({ commission, locale, previewUrl }: ProofViewerProps) {
  const t = await getTranslations({ locale, namespace: "Commissions" });
  const proof: CommissionAssetDto | null = currentProofAsset(commission);
  const photos = sourcePhotoAssets(commission);

  const dateFormat = new Intl.DateTimeFormat(locale === "ro" ? "ro-RO" : "en-RO", {
    dateStyle: "medium",
  });

  return (
    <section className="proof-viewer" aria-labelledby="proof-viewer-title">
      <p className="section-label">{t("proofLabel")}</p>
      <h2 id="proof-viewer-title" className="proof-viewer__title">
        {proof
          ? t("proofRevision", { revision: commission.proof_revision })
          : t("proofPendingTitle")}
      </h2>

      {proof ? (
        <div className="proof-viewer__card">
          {previewUrl ? (
            // The proxy/signed URL is authenticated server-side; this element
            // only ever renders the URL it was handed.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              className="proof-viewer__image"
              src={previewUrl}
              alt={t("proofAlt", { revision: commission.proof_revision })}
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="proof-viewer__placeholder" role="status">
              <p className="proof-viewer__placeholder-title">{t("proofDeliveryPending")}</p>
              <p>{t("proofDeliveryPendingCopy")}</p>
            </div>
          )}

          <dl className="proof-viewer__meta">
            <div>
              <dt>{t("proofFile")}</dt>
              <dd>{proof.display_filename}</dd>
            </div>
            <div>
              <dt>{t("proofSent")}</dt>
              <dd>
                {dateFormat.format(new Date(proof.finalized_at ?? proof.created_at))}
              </dd>
            </div>
            <div>
              <dt>{t("proofState")}</dt>
              <dd>
                {t.has(assetStateKeys[proof.state] ?? "")
                  ? t(assetStateKeys[proof.state])
                  : proof.state}
              </dd>
            </div>
          </dl>
        </div>
      ) : (
        <p className="proof-viewer__empty">{t("proofPendingCopy")}</p>
      )}

      <div className="proof-viewer__photos">
        <p className="section-label">{t("photosLabel")}</p>
        {photos.length === 0 ? (
          <p className="proof-viewer__empty">{t("photosEmpty")}</p>
        ) : (
          <ul className="proof-viewer__photo-list">
            {photos.map((photo) => (
              <li key={photo.id} className="proof-viewer__photo">
                <span className="proof-viewer__photo-name">{photo.display_filename}</span>
                <span className="proof-viewer__photo-meta">
                  {t.has(assetStateKeys[photo.state] ?? "")
                    ? t(assetStateKeys[photo.state])
                    : photo.state}
                  {photo.virus_scan_state !== "clean"
                    ? ` · ${t("photoScanPending")}`
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
