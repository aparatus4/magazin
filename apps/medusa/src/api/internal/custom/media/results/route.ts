import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import {
  MEDIA_RESULT_SIGNATURE_TOLERANCE_MS,
  MediaResultSchema,
  MEDIA_RESULT_SCHEMA_VERSION,
} from "@forma/contracts/commission"

import { sendCommissionError } from "../../../../../lib/commissions/http"
import { resolveMediaResultKeyring } from "../../../../../lib/media"
import { verifyResultSignature } from "../../../../../lib/media/result-auth"
import { claimReplayNonce } from "../../../../../lib/security/store"
import { recordWorkerResultWorkflow } from "../../../../../workflows/commissions/record-worker-result"

/**
 * POST /internal/custom/media/results
 *
 * The one way a quarantined photograph becomes deliverable (§8.7.3 E9, §9.6).
 *
 * Not a Store route and not an Admin route: the worker has no session and no
 * role, so this is authenticated by a rotating HMAC key over the raw body plus
 * a single-use nonce, and the id it may settle comes from the document it signs
 * — never from the query string.
 *
 * The order is the security story:
 *
 * 1. the keyring is resolved first and fails closed: no keyring is a 503, never
 *    an unsigned allow;
 * 2. signature (constant-time, clock-bounded, body-bound) → 401;
 * 3. nonce claim → 409 on a replay, 503 when the claim store cannot answer;
 * 4. body validated against the shared contract → 400;
 * 5. the asset is resolved from the result's own `asset_id` and the pure policy
 *    decides (`lib/media/result-policy.ts`);
 * 6. the workflow writes through the module's single transition, which appends
 *    the audit row in the same transaction.
 *
 * Every refusal is `{ type, code, message }` with `message === code`, so the
 * worker's log carries a stable code and never a payload, a key or a hash.
 */

function refuse(res: MedusaResponse, status: number, code: string): void {
  res
    .status(status)
    .json({ type: status === 404 ? "not_found" : "conflict", code, message: code })
}

export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  try {
    let keyring
    try {
      keyring = resolveMediaResultKeyring()
    } catch (error) {
      // A deployment gap, not the caller's mistake: 503 and none of the detail.
      if (error instanceof Error && error.message.startsWith("MEDIA_NOT_CONFIGURED")) {
        res.status(503).json({
          type: "service_unavailable",
          code: "MEDIA_NOT_CONFIGURED",
          message: "MEDIA_NOT_CONFIGURED",
        })
        return
      }
      throw error
    }

    const rawBody = (req as MedusaRequest & { rawBody?: Buffer }).rawBody
    const auth = verifyResultSignature({
      keyring,
      headers: req.headers,
      rawBody,
      now: new Date(),
    })
    if (!auth.ok) {
      res.status(401).json({ type: "unauthorized", code: auth.refusal, message: auth.refusal })
      return
    }

    // A captured request inside the clock window must not apply twice. The nonce
    // is claimed before the body is read: a malformed body burns one nonce, and
    // the worker's retry mints a new one.
    const nonce = await claimReplayNonce({
      namespace: `media-result:${MEDIA_RESULT_SCHEMA_VERSION}`,
      nonce: auth.nonce,
      // Twice the clock window: anything older than the tolerance cannot pass
      // the signature check anyway, so this is the longest a nonce can matter.
      ttlMs: MEDIA_RESULT_SIGNATURE_TOLERANCE_MS * 2,
    })
    if (nonce === "replayed") {
      refuse(res, 409, "RESULT_REPLAYED")
      return
    }
    if (nonce === "unavailable") {
      res.status(503).json({
        type: "service_unavailable",
        code: "SECURITY_STORE_UNAVAILABLE",
        message: "SECURITY_STORE_UNAVAILABLE",
      })
      return
    }

    const parsed = MediaResultSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({ type: "invalid_data", code: "INVALID_RESULT", message: "INVALID_RESULT" })
      return
    }

    const { result } = await recordWorkerResultWorkflow(req.scope).run({
      input: { result: parsed.data },
    })

    res.json(result)
  } catch (error) {
    sendCommissionError(res, error)
  }
}
