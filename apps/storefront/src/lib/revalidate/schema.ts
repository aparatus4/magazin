import { cmsRevalidateBodySchema, collectCmsTags } from "@forma/contracts/cms";
import { z } from "zod";

/**
 * Body contract for `POST /api/revalidate`.
 *
 * Strict: an unknown key is a mistake in the caller, not something to ignore.
 * Handles are validated as slugs here and again when the tag is built.
 *
 * Two halves share the body:
 *
 * - The Medusa catalogue half (`catalog`, `region`, `*Handles`) names Medusa
 *   entities and is emitted by Medusa.
 * - The `content` half (§9.8 Phase 5) is emitted by `apps/cms` when an editor
 *   publishes a project, article, material, homepage or About change.
 */

const handle = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9-]{0,127}$/, "must be a lowercase slug");

export const revalidateRequestSchema = z
  .strictObject({
    catalog: z.boolean().optional(),
    region: z.boolean().optional(),
    productHandles: z.array(handle).max(50).optional(),
    categoryHandles: z.array(handle).max(50).optional(),
    collectionHandles: z.array(handle).max(50).optional(),
    content: cmsRevalidateBodySchema.optional(),
  })
  .refine(
    (value) =>
      Boolean(value.catalog) ||
      Boolean(value.region) ||
      (value.productHandles?.length ?? 0) > 0 ||
      (value.categoryHandles?.length ?? 0) > 0 ||
      (value.collectionHandles?.length ?? 0) > 0 ||
      collectCmsTags(value.content).length > 0,
    { message: "ask for at least one tag to revalidate" },
  );

export type RevalidateRequest = z.infer<typeof revalidateRequestSchema>;
