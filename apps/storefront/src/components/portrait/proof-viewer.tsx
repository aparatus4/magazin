import { getTranslations } from "next-intl/server";
import type { CommissionAssetDto, CommissionDto } from "@forma/contracts/commission";
import {
  canDeleteSourcePhoto,
  canWithdrawMarketingConsent,
  currentProofAsset,
  sourcePhotoAssets,
} from "@/lib/commissions/policy";
import { DeletePhotoButton } from "./delete-photo";
import { PrivateImage } from "./private-image";
import { MarketingWithdraw } from "./withdraw-marketing";

/**
 * The proof the studio has sent, and the photographs the customer provided.
 *
 * D-1 is settled as a hybrid: proofs and models are proxied through
 * `/api/private/commissions/<public_asset_id>`, and only thumbnails may use a
 * short-lived signed redirect. The page therefore passes `previewUrl` — built
 * from the public asset id, never a storage key — and this component renders
 * the bytes through the proxy. When there is nothing to deliver yet (no proof,
 * no private storage in this checkout) it states that plainly instead of
 * showing a broken image.
 */

export interface ProofViewerProps {
  commission: CommissionDto;
  locale: string;
  /** The proxy URL for the current proof, or `null` when there is nothing to deliver. */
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

  /** The one honest state for "no bytes to show", shared by both branches. */
  const deliveryPending = (
    <div className="proof-viewer__placeholder" role="status">
      <p className="proof-viewer__placeholder-title">{t("proofDeliveryPending")}</p>
      <p>{t("proofDeliveryPendingCopy")}</p>
    </div>
  );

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
            // D-1 is settled as a hybrid: this URL is the local proxy, so no
            // signed storage URL ever reaches the browser. `PrivateImage` falls
            // back to the same honest state the un-deliverable case shows when
            // the proxy answers 404/503 (no bucket here, asset retired,
            // session expired mid-page).
            <PrivateImage
              className="proof-viewer__image"
              src={previewUrl}
              alt={t("proofAlt", { revision: commission.proof_revision })}
              fallback={deliveryPending}
            />
          ) : (
            deliveryPending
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
                <span className="proof-viewer__photo-aside">
                  <span className="proof-viewer__photo-meta">
                    {t.has(assetStateKeys[photo.state] ?? "")
                      ? t(assetStateKeys[photo.state])
                      : photo.state}
                    {photo.virus_scan_state !== "clean"
                      ? ` · ${t("photoScanPending")}`
                      : ""}
                  </span>
                  {canWithdrawMarketingConsent(photo) ? (
                    // D-39.8: the owner's own withdrawal of the promotional
                    // permission. The photograph stays in the commission; only
                    // the public copy goes. Drawn as a chip so it cannot be
                    // confused with the delete-on-request link beside it.
                    <MarketingWithdraw
                      commissionId={commission.id}
                      assetId={photo.id}
                      locale={locale}
                      labels={{
                        withdraw: t("marketingWithdraw"),
                        label: t("marketingWithdrawLabel", {
                          name: photo.display_filename,
                        }),
                        confirmCopy: t("marketingWithdrawCopy"),
                        confirm: t("marketingWithdrawConfirm"),
                        cancel: t("marketingWithdrawCancel"),
                        withdrawing: t("marketingWithdrawing"),
                        withdrawn: t("marketingWithdrawn"),
                        errors: {
                          errorUploadUnavailable: t("marketingWithdrawUnavailable"),
                          errorNotFound: t("marketingWithdrawGone"),
                          errorSessionExpired: t("errorSessionExpired"),
                          errorThrottled: t("errorThrottled"),
                          errorInvalidInput: t("errorInvalidInput"),
                          errorGeneric: t("marketingWithdrawError"),
                        },
                        fallback: t("marketingWithdrawError"),
                      }}
                    />
                  ) : null}
                  {canDeleteSourcePhoto(photo) ? (
                    // The owner's deletion request (§9.6 2357, D-35): immediate,
                    // no window, and it outranks the promotional permission.
                    <DeletePhotoButton
                      commissionId={commission.id}
                      assetId={photo.id}
                      locale={locale}
                      labels={{
                        delete: t("photoDelete"),
                        label: t("photoDeleteLabel", { name: photo.display_filename }),
                        confirmCopy: t("photoDeleteConfirmCopy"),
                        confirm: t("photoDeleteConfirm"),
                        cancel: t("photoDeleteCancel"),
                        deleting: t("photoDeleting"),
                        deleted: t("photoDeleted"),
                        error: t("photoDeleteError"),
                      }}
                    />
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
