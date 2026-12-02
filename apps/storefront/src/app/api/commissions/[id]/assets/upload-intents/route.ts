import { NextResponse } from "next/server";
import { z } from "zod";
import { getCustomerSession } from "@/lib/auth/session";
import { createUploadIntent } from "@/lib/commissions/api";
import {
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_FILENAME,
  PORTRAIT_MARKETING_CONSENT_VERSION,
} from "@/lib/commissions/policy";
import { MutationRejectedError } from "@/lib/security/policy";
import { guardMutation } from "@/lib/security/request";

/**
 * POST /api/commissions/:id/assets/upload-intents
 *
 * A thin, authenticated hop between the browser and Medusa. It exists because
 * the customer JWT is HttpOnly: the uploader cannot sign its own request, so the
 * server attaches the bearer token and the publishable key here.
 *
 * The body is re-validated against the same contract the Medusa route uses. That
 * is defence in depth, not the control — Medusa re-checks ownership, the status
 * window and the consent block, and it re-derives every key.
 */

const BodySchema = z
  .object({
    // A customer may only add source photos; proofs and finals are studio output.
    role: z.literal("source_photo"),
    content_type: z.enum(["image/jpeg", "image/png", "image/webp"]),
    display_filename: z.string().trim().min(1).max(MAX_UPLOAD_FILENAME),
    claimed_byte_size: z.number().int().positive().max(MAX_UPLOAD_BYTES),
    consent_version: z.string().trim().min(1).max(32),
    /**
     * A checkbox, not a version: the browser never chooses which consent text
     * it is agreeing to. The version attached here is the one this deployment
     * rendered, and Medusa refuses it if it does not recognise it.
     */
    marketing_consent: z.boolean().optional(),
  })
  .strict();

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const session = await getCustomerSession();
  if (!session) {
    return NextResponse.json({ code: "AUTHENTICATION_REQUIRED" }, { status: 401 });
  }

  try {
    await guardMutation("commission:upload");
  } catch (error) {
    if (error instanceof MutationRejectedError) {
      return NextResponse.json(
        { code: error.code === "rate_limited" ? "RATE_LIMITED" : "REQUEST_REJECTED" },
        { status: error.code === "rate_limited" ? 429 : 403 },
      );
    }
    throw error;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ code: "INVALID_INPUT" }, { status: 400 });
  }

  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ code: "INVALID_INPUT" }, { status: 400 });
  }

  const result = await createUploadIntent(session.token, id, {
    role: parsed.data.role,
    content_type: parsed.data.content_type,
    display_filename: parsed.data.display_filename,
    claimed_byte_size: parsed.data.claimed_byte_size,
    source_photo_consent: { consent_version: parsed.data.consent_version },
    ...(parsed.data.marketing_consent
      ? { marketing_consent: { consent_version: PORTRAIT_MARKETING_CONSENT_VERSION } }
      : {}),
  });

  if (!result.ok) {
    return NextResponse.json(
      { code: result.failure.code },
      { status: result.failure.status === 0 ? 503 : result.failure.status },
    );
  }

  return NextResponse.json(
    { asset: result.data.asset, upload_intent: result.data.intent },
    { headers: { "cache-control": "no-store" } },
  );
}
