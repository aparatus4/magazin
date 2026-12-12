/**
 * Compatibility name for the quarantine reader.
 *
 * The implementation lives in `r2-reader.ts` since the mesh parser needed the
 * same bounded, digest-verifying read (PLAN.md §9.7 item 2567): two pipelines,
 * one reader, one place where the byte ceiling is enforced. This module keeps
 * the image pipeline's import path and its vocabulary (`QuarantineStore`,
 * `QuarantineStoreError`) so nothing that already reads quarantine changed.
 */
export {
  QuarantineStoreError,
  createQuarantineStore,
  readBoundedStream,
} from "./r2-reader.ts"
export type {
  QuarantineReadOptions,
  QuarantineReadResult,
  QuarantineStore,
  QuarantineStoreConfig,
} from "./r2-reader.ts"
