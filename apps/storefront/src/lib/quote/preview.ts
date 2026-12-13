import { QUOTE_MESH_EXTENSIONS, type QuoteMeshExtension } from "@forma/contracts/quote";

export type { QuoteMeshExtension };

/**
 * The rules of the browser preview (PLAN.md §9.7 item 2572).
 *
 * Pure on purpose — no `server-only`, no `next/*`, no DOM, no `three` — so the
 * component, the worker and `node --test` all read one table. The preview is
 * cosmetic: nothing here produces a number the server is allowed to trust, and
 * nothing here may be sent to Medusa as geometry.
 */

/** Above this, a phone tab dies parsing and the customer gets a spinner. */
export const QUOTE_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;

/**
 * The worker is killed at this budget. The plan fixes 8 s: long enough for a
 * 4 MB STL on a mid-range laptop, short enough that a hostile file cannot hold
 * a tab.
 */
export const QUOTE_PREVIEW_TIMEOUT_MS = 8_000;

/**
 * A triangle ceiling for the preview alone, independent of the server's
 * 750,000: this runs on the customer's device, and 500k non-indexed triangles
 * is already ~54 MB of Float32 positions.
 */
export const QUOTE_PREVIEW_MAX_TRIANGLES = 500_000;

export type PreviewSkipReason = "empty" | "too_large" | "unsupported";

export type PreviewDecision =
  | { kind: "preview"; extension: QuoteMeshExtension }
  | { kind: "skip"; reason: PreviewSkipReason };

/** The extension from a filename, lower-cased, or null when there is none. */
export function extensionOf(name: string): string | null {
  const match = /\.([A-Za-z0-9]+)$/.exec(name.trim());
  return match && match[1] ? match[1].toLowerCase() : null;
}

/**
 * Whether a chosen file gets a browser preview.
 *
 * The decision is made from the filename and size the browser reports — both
 * claims — but that only decides whether to paint something. What the file
 * *is* is decided by the parser on the server, after upload.
 */
export function previewDecision(input: { name: string; size: number }): PreviewDecision {
  if (input.size <= 0) return { kind: "skip", reason: "empty" };
  const extension = extensionOf(input.name);
  if (!extension || !(QUOTE_MESH_EXTENSIONS as readonly string[]).includes(extension)) {
    return { kind: "skip", reason: "unsupported" };
  }
  if (input.size > QUOTE_PREVIEW_MAX_BYTES) return { kind: "skip", reason: "too_large" };
  return { kind: "preview", extension: extension as QuoteMeshExtension };
}

/** The three axes of a preview's bounding box, in model units. */
export type PreviewBounds = { x: number; y: number; z: number };

export type PreviewWorkerMessage =
  | {
      type: "geometry";
      id: number;
      /** Non-indexed triangle soup: 9 floats per triangle. */
      positions: Float32Array;
      triangleCount: number;
      bounds: PreviewBounds;
    }
  | { type: "error"; id: number; code: PreviewErrorCode };

export type PreviewErrorCode = "parse_failed" | "too_complex" | "empty" | "unsupported";

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Validate what the worker returned.
 *
 * The worker is our own code, but it parses bytes the customer chose, so its
 * output is not trusted blindly: a NaN vertex would poison the camera maths and
 * a count that disagrees with the buffer is a bug worth refusing rather than
 * painting. Returns null for anything that does not fit the contract.
 */
export function parsePreviewMessage(raw: unknown): PreviewWorkerMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const message = raw as Record<string, unknown>;
  if (!Number.isInteger(message.id) || (message.id as number) < 0) return null;

  if (message.type === "error") {
    const code = message.code;
    if (code === "parse_failed" || code === "too_complex" || code === "empty" || code === "unsupported") {
      return { type: "error", id: message.id as number, code };
    }
    return null;
  }

  if (message.type !== "geometry") return null;

  const positions = message.positions;
  if (!(positions instanceof Float32Array)) return null;
  // Non-indexed triangles only: one vertex is three floats, one triangle nine.
  if (positions.length === 0 || positions.length % 9 !== 0) return null;

  const triangleCount = positions.length / 9;
  if (triangleCount > QUOTE_PREVIEW_MAX_TRIANGLES) return null;
  if (message.triangleCount !== triangleCount) return null;

  // A cheap sanity pass, not a full scan of a large buffer: the loader already
  // rejects NaN geometry, and the camera only reads the bounds.
  for (const value of [positions[0], positions[positions.length - 1]]) {
    if (value === undefined || !isFiniteNumber(value)) return null;
  }

  const bounds = message.bounds;
  if (typeof bounds !== "object" || bounds === null) return null;
  const box = bounds as Record<string, unknown>;
  const axes = [box.x, box.y, box.z];
  if (!axes.every((axis) => isFiniteNumber(axis) && axis >= 0)) return null;
  if (Math.max(box.x as number, box.y as number, box.z as number) <= 0) return null;

  return {
    type: "geometry",
    id: message.id as number,
    positions,
    triangleCount,
    bounds: { x: box.x as number, y: box.y as number, z: box.z as number },
  };
}

/** `120 × 80 × 40` in model units — no `mm`, because the file carries no unit. */
export function formatExtent(bounds: PreviewBounds): string {
  const round = (value: number) => {
    const rounded = Math.round(value * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  };
  return `${round(bounds.x)} × ${round(bounds.y)} × ${round(bounds.z)}`;
}

/** `1,234` — a count a customer can read at a glance. */
export function formatCount(value: number): string {
  return Math.trunc(value).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
