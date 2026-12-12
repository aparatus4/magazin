/**
 * The start form's rules (§9.7's quote-surface box, the create/upload half).
 *
 * Pure by design so `node --test` can exercise it: the ceiling and the formats
 * come from the shared contract, the *offered* formats from the capabilities
 * document the studio configured, and the browser only chooses among them. A
 * file the server would refuse is refused here first, with a specific reason,
 * instead of after a 25 MiB upload.
 */

import {
  QUOTE_INTAKE_MAX_BYTES,
  QUOTE_MESH_EXTENSIONS,
  type QuoteCapabilities,
  type QuoteProcessCapability,
} from "@forma/contracts/quote"

export const QUOTE_FILE_INPUT_ACCEPT = QUOTE_MESH_EXTENSIONS.map((ext) => `.${ext}`).join(",")

export type QuoteFileProblem = "empty" | "unsupported" | "not_offered" | "too_large"

/** The lowercase extension of a file name, or null when it is not a mesh format. */
export function quoteFileExtension(name: string): string | null {
  const match = /\.([A-Za-z0-9]+)$/.exec(name.trim())
  if (!match) return null
  const extension = match[1].toLowerCase()
  return (QUOTE_MESH_EXTENSIONS as readonly string[]).includes(extension)
    ? extension
    : null
}

/** The declared content type for the upload intent; never trusted as the truth. */
export function quoteFileContentType(extension: string): string {
  return extension === "stl" ? "model/stl" : "application/octet-stream"
}

export function quoteFileProblem(input: {
  name: string
  size: number
  /** The formats the chosen process accepts, from the capabilities document. */
  extensions: readonly string[]
}): QuoteFileProblem | null {
  const extension = quoteFileExtension(input.name)
  if (!extension) return "unsupported"
  if (!input.extensions.includes(extension)) return "not_offered"
  if (!Number.isFinite(input.size) || input.size <= 0) return "empty"
  if (input.size > QUOTE_INTAKE_MAX_BYTES) return "too_large"
  return null
}

/** The process a form default may point at: the first the studio offers. */
export function firstProcess(capabilities: QuoteCapabilities): QuoteProcessCapability {
  return capabilities.processes[0]!
}

/**
 * Resolve a (process, material, finish) triple against the menu.
 *
 * The three selects depend on each other: a finish belongs to the material that
 * offers it, and a material to the process. A key that is no longer offered
 * (the customer changed process) resolves to the first offered one rather than
 * to a cross product the server would refuse.
 */
export function resolveSelection(
  capabilities: QuoteCapabilities,
  selection: { process: string; material: string; finish: string },
): { process: QuoteProcessCapability; material: string; finish: string } {
  const process =
    capabilities.processes.find((candidate) => candidate.key === selection.process) ??
    firstProcess(capabilities)
  const material =
    process.materials.find((candidate) => candidate.key === selection.material) ??
    process.materials[0]!
  const finish =
    material.finishes.find((candidate) => candidate.key === selection.finish) ??
    material.finishes[0]!
  return { process, material: material.key, finish: finish.key }
}

/** A quote can only be created from a complete, in-range selection plus a file. */
export function canCreateQuote(input: {
  process: string
  material: string
  finish: string
  quantity: number
  fileProblem: QuoteFileProblem | null
}): boolean {
  if (!input.process || !input.material || !input.finish) return false
  if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 100) {
    return false
  }
  return input.fileProblem === null
}
