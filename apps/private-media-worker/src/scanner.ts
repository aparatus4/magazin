import { connect } from "node:net"

import { IMAGE_SOURCE_MAX_BYTES } from "./image-limits.ts"

/**
 * Minimal ClamAV `clamd` client speaking the INSTREAM protocol directly.
 *
 * Why not an npm client: the INSTREAM protocol is four bytes of framing and a
 * text response, and every dependency in the ingestion path is attack surface.
 * Fail-closed is the whole contract here (invariant I10) — a timeout, a closed
 * socket, a malformed reply, or an oversize input all deny the file.
 *
 * INSTREAM framing:
 *   -> "zINSTREAM\0"
 *   -> [uint32 BE length][chunk] ... repeated
 *   -> [uint32 BE 0]                      (end of stream)
 *   <- "stream: OK\0" | "stream: <sig> FOUND\0" | "<msg> ERROR\0"
 */

export type ScanVerdict =
  | { verdict: "clean" }
  | { verdict: "infected"; signature: string }
  | { verdict: "error"; code: "E_SCAN" | "E_SCAN_TIMEOUT" }

export interface Scanner {
  scan(bytes: Uint8Array): Promise<ScanVerdict>
  ping(): Promise<boolean>
}

export type ClamdScannerOptions = {
  host: string
  port: number
  timeoutMs: number
  maxBytes?: number
  chunkBytes?: number
}

const COMMAND_PREFIX = Buffer.from("zINSTREAM\0", "ascii")
const PING_COMMAND = Buffer.from("zPING\0", "ascii")
const RESPONSE_LIMIT = 4 * 1024

function frameStream(payload: Uint8Array, chunkBytes: number): Buffer {
  const chunks: Buffer[] = [COMMAND_PREFIX]
  for (let offset = 0; offset < payload.length; offset += chunkBytes) {
    const slice = payload.subarray(offset, Math.min(offset + chunkBytes, payload.length))
    const header = Buffer.allocUnsafe(4)
    header.writeUInt32BE(slice.length, 0)
    chunks.push(header, Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength))
  }
  const terminator = Buffer.alloc(4)
  chunks.push(terminator)
  return Buffer.concat(chunks)
}

function readResponse(
  options: ClamdScannerOptions,
  payload: Buffer,
): Promise<{ ok: true; text: string } | { ok: false; code: "E_SCAN" | "E_SCAN_TIMEOUT" }> {
  return new Promise((resolve) => {
    let settled = false
    let responseBytes = 0
    const collected: Buffer[] = []
    const socket = connect({ host: options.host, port: options.port })

    const finish = (result: { ok: true; text: string } | { ok: false; code: "E_SCAN" | "E_SCAN_TIMEOUT" }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(result)
    }

    const timer = setTimeout(() => finish({ ok: false, code: "E_SCAN_TIMEOUT" }), options.timeoutMs)

    socket.on("error", () => finish({ ok: false, code: "E_SCAN" }))
    socket.on("close", () => {
      const text = Buffer.concat(collected).toString("utf8").replace(/\0+$/, "").trim()
      if (text.length > 0) finish({ ok: true, text })
      else finish({ ok: false, code: "E_SCAN" })
    })
    socket.on("data", (chunk: Buffer) => {
      responseBytes += chunk.byteLength
      if (responseBytes > RESPONSE_LIMIT) {
        finish({ ok: false, code: "E_SCAN" })
        return
      }
      collected.push(chunk)
      const text = Buffer.concat(collected).toString("utf8")
      if (text.includes("\0")) finish({ ok: true, text })
    })
    socket.on("connect", () => {
      socket.write(payload)
    })
  })
}

function interpret(text: string): ScanVerdict {
  const normalized = text.replace(/\0/g, "").trim()

  const found = /^(?:stream|INSTREAM):\s*([^:]{1,200})\s+FOUND$/i.exec(normalized)
  if (found) {
    const signature = (found[1] ?? "").replace(/[^A-Za-z0-9._:+-]/g, "").slice(0, 120)
    return { verdict: "infected", signature: signature.length > 0 ? signature : "unknown" }
  }
  if (/^(?:stream|INSTREAM):\s*OK$/i.test(normalized)) return { verdict: "clean" }
  return { verdict: "error", code: "E_SCAN" }
}

export function createClamdScanner(options: ClamdScannerOptions): Scanner {
  const maxBytes = options.maxBytes ?? IMAGE_SOURCE_MAX_BYTES
  const chunkBytes = options.chunkBytes ?? 64 * 1024

  return {
    async scan(bytes: Uint8Array): Promise<ScanVerdict> {
      if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
        return { verdict: "error", code: "E_SCAN" }
      }
      const response = await readResponse(options, frameStream(bytes, chunkBytes))
      if (!response.ok) return { verdict: "error", code: response.code }
      return interpret(response.text)
    },

    async ping(): Promise<boolean> {
      const response = await readResponse(options, PING_COMMAND)
      return response.ok && /^PONG$/i.test(response.text.replace(/\0/g, "").trim())
    },
  }
}

/** Exposed for tests: the exact framing a clamd server will receive. */
export function __frameStreamForTest(payload: Uint8Array, chunkBytes = 64 * 1024): Buffer {
  return frameStream(payload, chunkBytes)
}
