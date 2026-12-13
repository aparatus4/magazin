/**
 * The browser E2E gate: every journey in `scripts/e2e/journeys/`, then the
 * visual baselines. Each journey is its own process, so one suite's crashed
 * browser cannot take the run down and its output stays readable.
 *
 * Requires the seeded Medusa at :9000 and the storefront at :3000
 * (`pnpm --filter @forma/storefront dev`). Run:
 *
 *     pnpm test:e2e
 *     pnpm test:e2e -- --no-visual     # journeys only
 *
 * The workflow half of the same acceptance box is `pnpm test:workflows`, which
 * needs the Medusa server stopped first.
 */
import { spawn } from "node:child_process";
import path from "node:path";

const JOURNEYS = [
  ["purchase", "browse → product → bag → Stripe test checkout"],
  [
    "purchase-signed-in",
    "register → product → bag → checkout → Stripe test checkout (the bound-cart path)",
  ],
  ["discovery", "search, mega menu, mobile dialog, projects"],
  ["quote", "quote file step: draw, count, and refuse bad files"],
  ["portrait", "portrait brief → photograph through the private gateway → commission page"],
  [
    "keyboard",
    "the whole checkout driven by Tab, Shift+Tab, Space and Enter (journey 8)",
  ],
  [
    "cms",
    "CMS case studies: server-rendered index, detail, home band, revalidation, empty state (journey 5)",
  ],
];

const withVisual = !process.argv.includes("--no-visual");

const results = [];

for (const [name, what] of JOURNEYS) {
  console.log(`\n── ${name}: ${what}`);
  const code = await run(process.execPath, [
    path.resolve("scripts/e2e/journeys", `${name}.mjs`),
  ]);
  results.push([code === 0 ? "PASS" : "FAIL", name]);
}

if (withVisual) {
  console.log("\n── visual regression");
  const code = await run(process.execPath, [
    path.resolve("scripts/e2e/visual.mjs"),
  ]);
  results.push([code === 0 ? "PASS" : "FAIL", "visual"]);
}

const failed = results.filter(([status]) => status === "FAIL");
console.log(
  `\nE2E: ${results.length - failed.length}/${results.length} suites passed` +
    (failed.length ? ` (${failed.map(([, name]) => name).join(", ")})` : ""),
);
if (failed.length) process.exitCode = 1;

function run(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: "inherit" });
    child.on("close", (code) => resolve(code ?? 1));
  });
}
