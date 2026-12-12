#!/usr/bin/env node
/**
 * Dependency-free load probe for the storefront's read paths.
 *
 *   node scripts/load/read-paths.mjs --base=http://localhost:3000 \
 *     --paths=/ro,/ro/shop,/ro/products/halo-lamp --connections=20 --duration=15
 *
 * Each path is exercised by N concurrent workers for D seconds. Latencies are
 * reported as p50/p95/p99 plus requests/second and the error tally. Local
 * targets only by default: pointing this at a paid host without intent is how
 * an operator accidentally becomes a Denial-of-Service.
 */
const args = Object.fromEntries(
  process.argv.slice(2).map((arg) => {
    const [key, ...rest] = arg.replace(/^--/, "").split("=");
    return [key, rest.join("=")];
  }),
);

const BASE = (args.base ?? "http://localhost:3000").replace(/\/$/, "");
const PATHS = (args.paths ?? "/ro,/ro/shop,/ro/products/halo-lamp").split(",");
const CONNECTIONS = Number(args.connections ?? 20);
const DURATION = Number(args.duration ?? 15);
const HEADERS = args.header
  ? Object.fromEntries(args.header.split(",").map((pair) => pair.split(":")))
  : {};

if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE) && args["allow-remote"] !== "true") {
  console.error("Refusing a non-local base without --allow-remote=true");
  process.exit(2);
}

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];

const runOne = async (path) => {
  const latencies = [];
  const statuses = {};
  const deadline = Date.now() + DURATION * 1000;
  let errors = 0;

  const worker = async () => {
    while (Date.now() < deadline) {
      const started = performance.now();
      try {
        const response = await fetch(`${BASE}${path}`, {
          headers: { "user-agent": "FORMA-load-probe/1.0", ...HEADERS },
          signal: AbortSignal.timeout(30_000),
        });
        await response.arrayBuffer();
        statuses[response.status] = (statuses[response.status] ?? 0) + 1;
      } catch {
        errors += 1;
      }
      latencies.push(performance.now() - started);
    }
  };

  await Promise.all(Array.from({ length: CONNECTIONS }, worker));
  latencies.sort((a, b) => a - b);
  const ok = Object.entries(statuses)
    .filter(([status]) => status.startsWith("2"))
    .reduce((sum, [, count]) => sum + count, 0);
  return {
    path,
    requests: latencies.length,
    ok,
    errors,
    statuses,
    rps: +(latencies.length / DURATION).toFixed(1),
    p50: +percentile(latencies, 50).toFixed(1),
    p95: +percentile(latencies, 95).toFixed(1),
    p99: +percentile(latencies, 99).toFixed(1),
    max: +latencies[latencies.length - 1].toFixed(1),
  };
};

console.log(
  `load: ${BASE} — ${CONNECTIONS} connections × ${DURATION}s — ${PATHS.length} paths`,
);
const results = [];
for (const path of PATHS) {
  const row = await runOne(path);
  results.push(row);
  console.log(
    `${row.path.padEnd(34)} ${String(row.requests).padStart(5)} req  ` +
      `${String(row.rps).padStart(6)} rps  p50 ${String(row.p50).padStart(6)} ms  ` +
      `p95 ${String(row.p95).padStart(6)} ms  p99 ${String(row.p99).padStart(6)} ms  ` +
      `max ${String(row.max).padStart(7)} ms  errors ${row.errors}  status ${JSON.stringify(row.statuses)}`,
  );
}

const failing = results.filter((row) => row.errors > 0 || row.ok === 0);
if (failing.length) process.exitCode = 1;
