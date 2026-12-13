import assert from "node:assert/strict"
import net from "node:net"
import { test } from "node:test"

import { __frameStreamForTest, createClamdScanner } from "../src/scanner.ts"

/**
 * A minimal clamd stand-in that speaks just enough of INSTREAM to prove the
 * client's framing and response handling. It records every stream it receives so
 * the test can assert exact wire bytes.
 */
function startFakeClamd(respond) {
  const streams = []
  const pings = []
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0)
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk])

      if (buffer.length >= 6 && buffer.subarray(0, 6).toString("ascii") === "zPING\0") {
        buffer = buffer.subarray(6)
        pings.push(true)
        socket.write(respond({ kind: "ping" }))
        return
      }

      if (buffer.length < 10 || buffer.subarray(0, 10).toString("ascii") !== "zINSTREAM\0") {
        return
      }

      let offset = 10
      const frames = []
      for (;;) {
        if (buffer.length < offset + 4) return // wait for more
        const length = buffer.readUInt32BE(offset)
        offset += 4
        if (length === 0) break
        if (buffer.length < offset + length) return
        frames.push(buffer.subarray(offset, offset + length))
        offset += length
      }

      buffer = buffer.subarray(offset)
      const payload = Buffer.concat(frames)
      streams.push({ payload, frameCount: frames.length })
      socket.write(respond({ kind: "stream", payload }))
    })
  })

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      resolve({
        port,
        streams,
        pings,
        close: () =>
          new Promise((done) => {
            server.close(() => done())
          }),
      })
    })
  })
}

test("framing matches the clamd INSTREAM protocol", () => {
  const framed = __frameStreamForTest(Buffer.from("hello world"), 4)
  assert.equal(framed.subarray(0, 10).toString("ascii"), "zINSTREAM\0")
  assert.equal(framed.readUInt32BE(10), 4)
  assert.equal(framed.subarray(14, 18).toString("ascii"), "hell")
  assert.equal(framed.readUInt32BE(18), 4)
  assert.equal(framed.subarray(22, 26).toString("ascii"), "o wo")
  assert.equal(framed.readUInt32BE(26), 3)
  assert.equal(framed.subarray(30, 33).toString("ascii"), "rld")
  assert.equal(framed.readUInt32BE(33), 0, "stream must end with a zero-length frame")
  assert.equal(framed.byteLength, 10 + 4 + 4 + 4 + 4 + 4 + 3 + 4)
})

test("a clean scan reports clean", async () => {
  const fake = await startFakeClamd(() => Buffer.from("stream: OK\0", "ascii"))
  try {
    const scanner = createClamdScanner({ host: "127.0.0.1", port: fake.port, timeoutMs: 2_000 })
    const verdict = await scanner.scan(Buffer.from("clean-bytes"))
    assert.deepEqual(verdict, { verdict: "clean" })
    assert.equal(fake.streams.length, 1)
    assert.equal(fake.streams[0].payload.toString("utf8"), "clean-bytes")
  } finally {
    await fake.close()
  }
})

test("an infected scan reports the signature", async () => {
  const fake = await startFakeClamd(({ kind }) =>
    kind === "stream"
      ? Buffer.from("stream: Win.Test.EICAR_HDB-1 FOUND\0", "ascii")
      : Buffer.from("PONG\0", "ascii"),
  )
  try {
    const scanner = createClamdScanner({ host: "127.0.0.1", port: fake.port, timeoutMs: 2_000 })
    const verdict = await scanner.scan(Buffer.from("X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR"))
    assert.deepEqual(verdict, { verdict: "infected", signature: "Win.Test.EICAR_HDB-1" })
  } finally {
    await fake.close()
  }
})

test("clamd errors fail closed", async () => {
  const fake = await startFakeClamd(() => Buffer.from("stream: lstat() failed. ERROR\0", "ascii"))
  try {
    const scanner = createClamdScanner({ host: "127.0.0.1", port: fake.port, timeoutMs: 2_000 })
    assert.deepEqual(await scanner.scan(Buffer.from("x")), { verdict: "error", code: "E_SCAN" })
  } finally {
    await fake.close()
  }
})

test("a silent clamd times out rather than allowing the file", async () => {
  const fake = await startFakeClamd(() => Buffer.alloc(0))
  try {
    const scanner = createClamdScanner({ host: "127.0.0.1", port: fake.port, timeoutMs: 150 })
    assert.deepEqual(await scanner.scan(Buffer.from("x")), { verdict: "error", code: "E_SCAN_TIMEOUT" })
  } finally {
    await fake.close()
  }
})

test("an unreachable clamd is an error, never a pass", async () => {
  const scanner = createClamdScanner({ host: "127.0.0.1", port: 1, timeoutMs: 300 })
  assert.deepEqual(await scanner.scan(Buffer.from("x")), { verdict: "error", code: "E_SCAN" })
})

test("oversize and empty inputs are refused before any bytes are sent", async () => {
  const fake = await startFakeClamd(() => Buffer.from("stream: OK\0", "ascii"))
  try {
    const scanner = createClamdScanner({ host: "127.0.0.1", port: fake.port, timeoutMs: 2_000, maxBytes: 4 })
    assert.deepEqual(await scanner.scan(Buffer.alloc(5)), { verdict: "error", code: "E_SCAN" })
    assert.deepEqual(await scanner.scan(Buffer.alloc(0)), { verdict: "error", code: "E_SCAN" })
    assert.equal(fake.streams.length, 0)
  } finally {
    await fake.close()
  }
})

test("ping detects a live daemon", async () => {
  const fake = await startFakeClamd(() => Buffer.from("PONG\0", "ascii"))
  try {
    const scanner = createClamdScanner({ host: "127.0.0.1", port: fake.port, timeoutMs: 2_000 })
    assert.equal(await scanner.ping(), true)
    assert.equal(fake.pings.length, 1)
  } finally {
    await fake.close()
  }
})
