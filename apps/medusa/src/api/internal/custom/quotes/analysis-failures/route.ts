import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import {
  QUOTE_FAILURE_SIGNATURE_TOLERANCE_MS,
  QuoteAnalysisFailureSchema,
} from "@forma/contracts/quote"

import {
  resolveFailureKeyring,
  verifyFailureSignature,
} from "../../../../../lib/quotes/failure-auth"
import { sendQuoteError } from "../../../../../lib/quotes/http"
import { claimReplayNonce } from "../../../../../lib/security/store"
import { recordAnalysisFailureWorkflow } from "../../../../../workflows/quotes/record-analysis-failure"

/**
 * POST /internal/custom/quotes/analysis-failures
 *
 * A parser attempt failed (§9.7 items 2562/2566). Not a Store route and not an
 * Admin route: the supervisor has no session and no role, so this is
 * authenticated by a rotating HMAC key over the exact bytes it sent plus a
 * single-use nonce — the same shape as the media result sink, with its own
 * keyring and prefix so neither credential can satisfy the other route.
 *
 * The order is the security story:
 *
 * 1. the keyring is resolved first and fails closed: no keyring is a 503, never
 *    an unsigned allow;
 * 2. signature (constant-time, clock-bounded, body-bound) → 401;
 * 3. nonce claim → 409 on a replay, 503 when the claim store cannot answer;
 * 4. the body is validated against the fixed four-code vocabulary → 400, so no
 *    path, stack trace or arbitrary prose can reach the customer's timeline;
 * 5. the workflow records the failure against the asset's own quote, and under
 *    three attempts enqueues a fresh job.
 *
 * Every refusal is `{ type, code, message }` with `message === code`.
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
      keyring = resolveFailureKeyring()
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
    const auth = verifyFailureSignature({
      keyring,
      headers: req.headers,
      rawBody,
      now: new Date(),
    })
    if (!auth.ok) {
      res.status(401).json({ type: "unauthorized", code: auth.refusal, message: auth.refusal })
      return
    }

    // A captured report inside the clock window must not apply twice. The nonce
    // is claimed before the body is read: a malformed body burns one nonce, and
    // the supervisor's retry mints a new one.
    const nonce = await claimReplayNonce({
      namespace: "quote-analysis-failure:v1",
      nonce: auth.nonce,
      // Twice the clock window: anything older cannot pass the signature check
      // anyway, so this is the longest a nonce can matter.
      ttlMs: QUOTE_FAILURE_SIGNATURE_TOLERANCE_MS * 2,
    })
    if (nonce === "replayed") {
      refuse(res, 409, "FAILURE_REPLAYED")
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

    const parsed = QuoteAnalysisFailureSchema.safeParse(req.body)
    if (!parsed.success) {
      res.status(400).json({
        type: "invalid_data",
        code: "INVALID_ANALYSIS_FAILURE",
        message: "INVALID_ANALYSIS_FAILURE",
      })
      return
    }

    const { result } = await recordAnalysisFailureWorkflow(req.scope).run({
      input: { failure: parsed.data },
    })

    res.json({
      terminal: result.terminal,
      requeued: result.requeued,
      asset_id: result.asset.id,
      state: result.asset.state,
    })
  } catch (error) {
    sendQuoteError(res, error)
  }
}
