/**
 * The start form's rules (§9.7's quote-surface box).
 *
 * The point of these cases is the *menu*, not the arithmetic: a file the studio
 * does not offer must be refused before it is uploaded, and a stale selection
 * after changing process must resolve to something the server will accept
 * rather than to a cross product it refuses.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  canCreateQuote,
  quoteFileContentType,
  quoteFileExtension,
  quoteFileProblem,
  resolveSelection,
} from "../src/lib/quotes/start.ts";

const capabilities = {
  schema_version: 1,
  capabilities_version: "test-v1",
  processes: [
    {
      key: "fdm",
      label: "FDM",
      extensions: ["stl", "obj"],
      build_envelope_mm: { x_mm: 200, y_mm: 200, z_mm: 200 },
      max_triangles: 750000,
      materials: [
        { key: "pla", label: "PLA", finishes: [{ key: "matte", label: "Matte" }] },
        { key: "petg", label: "PETG", finishes: [{ key: "gloss", label: "Gloss" }] },
      ],
      infill_percent: { min: 10, max: 100, step: 5 },
      layer_height_mm: { min: 0.1, max: 0.4, step: 0.05 },
      turnaround_business_days: 5,
    },
    {
      key: "sla",
      label: "SLA",
      extensions: ["stl"],
      build_envelope_mm: { x_mm: 120, y_mm: 120, z_mm: 180 },
      max_triangles: 500000,
      materials: [
        { key: "resin", label: "Resin", finishes: [{ key: "clear", label: "Clear" }] },
      ],
      infill_percent: null,
      layer_height_mm: { min: 0.025, max: 0.1, step: 0.025 },
      turnaround_business_days: 7,
    },
  ],
};

test("only the contract's mesh formats have an extension", () => {
  assert.equal(quoteFileExtension("Cube.STL"), "stl");
  assert.equal(quoteFileExtension("model.3mf"), "3mf");
  assert.equal(quoteFileExtension("notes.pdf"), null);
  assert.equal(quoteFileExtension("stl"), null);
  assert.equal(quoteFileContentType("stl"), "model/stl");
  assert.equal(quoteFileContentType("obj"), "application/octet-stream");
});

test("a file is refused for the first reason that applies", () => {
  const extensions = ["stl", "obj"];
  assert.equal(quoteFileProblem({ name: "a.stl", size: 10, extensions }), null);
  assert.equal(
    quoteFileProblem({ name: "a.step", size: 10, extensions }),
    "unsupported",
  );
  // A 3MF is a mesh, but this process does not offer it.
  assert.equal(
    quoteFileProblem({ name: "a.3mf", size: 10, extensions }),
    "not_offered",
  );
  assert.equal(quoteFileProblem({ name: "a.stl", size: 0, extensions }), "empty");
  assert.equal(
    quoteFileProblem({ name: "a.stl", size: 25 * 1024 * 1024 + 1, extensions }),
    "too_large",
  );
});

test("changing the process resolves to a material and finish it offers", () => {
  const resolved = resolveSelection(capabilities, {
    process: "sla",
    // PETG belongs to FDM; the resolver must not keep a stale cross product.
    material: "petg",
    finish: "matte",
  });
  assert.equal(resolved.process.key, "sla");
  assert.equal(resolved.material, "resin");
  assert.equal(resolved.finish, "clear");
});

test("an unknown process falls back to the first the studio offers", () => {
  const resolved = resolveSelection(capabilities, {
    process: "unknown",
    material: "",
    finish: "",
  });
  assert.equal(resolved.process.key, "fdm");
  assert.equal(resolved.material, "pla");
  assert.equal(resolved.finish, "matte");
});

test("a quote needs a complete selection, a bounded quantity and a usable file", () => {
  const base = { process: "fdm", material: "pla", finish: "matte", quantity: 1, fileProblem: null };
  assert.equal(canCreateQuote(base), true);
  assert.equal(canCreateQuote({ ...base, quantity: 0 }), false);
  assert.equal(canCreateQuote({ ...base, quantity: 101 }), false);
  assert.equal(canCreateQuote({ ...base, quantity: 1.5 }), false);
  assert.equal(canCreateQuote({ ...base, finish: "" }), false);
  assert.equal(canCreateQuote({ ...base, fileProblem: "too_large" }), false);
});
