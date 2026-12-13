#!/usr/bin/env node
/**
 * Migration drift gate (PLAN.md §8.7.2 V6, §8.7.5, §9.3).
 *
 * Every custom Medusa module keeps its DML models in `models/*.ts` and its
 * schema in `migrations/*.ts`. The two halves are written by different tools
 * (the DML compiler vs. the migration generator plus hand-written supplemental
 * SQL), so they can disagree without anything failing: a field added to a model
 * but not to a migration is a column that does not exist at runtime, a stale
 * snapshot makes the next generated migration try to add a column that is
 * already there, and a supplemental security index can lose its predicate in a
 * later "drop and recreate" without anyone noticing.
 *
 * This is a *static* comparison: no database, no build, no Medusa import. It has
 * three layers, each catching a different failure:
 *
 *   1. model <-> committed MikroORM snapshot (`.snapshot-<module>.json`):
 *      tables, columns, enum value sets, literal defaults, nullability and
 *      single-column uniques. A model field with no snapshot column means the
 *      snapshot is stale — which is the drift `medusa db:generate` reports one
 *      migration later, as a duplicate `add column` that fails at deploy.
 *   2. every model table and field must appear as a quoted identifier in that
 *      module's own migration sources, so a snapshot edited (or regenerated)
 *      without a migration is still caught.
 *   3. the supplemental security indexes §8.7.4 V6 requires, read from the
 *      migrations in execution order (a `drop index` + re-`create` pair resolves
 *      to its last definition, never its first).
 *
 * Modules without a committed snapshot (the reviews tables were created by
 * hand-written migrations) skip layer 1 and are covered by layers 2 and 3.
 *
 * Exit codes: 0 no drift, 1 drift found, 2 the tree could not be read.
 *
 * Usage:
 *   node scripts/security/check-migration-drift.mjs
 *   node scripts/security/check-migration-drift.mjs --root <repo-root>
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(here, "../..");

const parseArgs = (argv) => {
  let root = DEFAULT_ROOT;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root") {
      root = resolve(argv[(i += 1)]);
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0],
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { root };
};

/* ------------------------------------------------------------------------- *
 * Source helpers. No dependencies: this gate runs before/without a build.
 * ------------------------------------------------------------------------- */

/** Remove `//` and block comments while preserving string contents and line
 *  structure (so reported line numbers still point at the source). */
function stripComments(source) {
  let out = "";
  let i = 0;
  let state = "code";
  let quote = "";
  while (i < source.length) {
    const c = source[i];
    const n = source[i + 1];
    if (state === "code") {
      if (c === "/" && n === "/") {
        state = "line";
        i += 2;
        continue;
      }
      if (c === "/" && n === "*") {
        state = "block";
        i += 2;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") {
        state = "string";
        quote = c;
        out += c;
        i += 1;
        continue;
      }
      out += c;
      i += 1;
      continue;
    }
    if (state === "line") {
      if (c === "\n") {
        out += "\n";
        state = "code";
      }
      i += 1;
      continue;
    }
    if (state === "block") {
      if (c === "*" && n === "/") {
        state = "code";
        i += 2;
        continue;
      }
      if (c === "\n") out += "\n";
      i += 1;
      continue;
    }
    // string
    if (c === "\\") {
      out += c + (n ?? "");
      i += 2;
      continue;
    }
    if (c === quote) {
      out += c;
      state = "code";
      i += 1;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

const OPENERS = { "(": ")", "[": "]", "{": "}" };
const CLOSERS = new Set([")", "]", "}"]);

/** Text inside the balanced pair starting at `start`, plus the index after the
 *  closing character. Handles nested brackets and quoted strings. */
function readBalanced(source, start) {
  const open = source[start];
  const close = OPENERS[open];
  if (!close) throw new Error(`readBalanced called on ${JSON.stringify(open)}`);
  let depth = 0;
  let i = start;
  let quote = null;
  while (i < source.length) {
    const c = source[i];
    if (quote) {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i += 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      i += 1;
      continue;
    }
    if (c === open) depth += 1;
    else if (c === close) {
      depth -= 1;
      if (depth === 0) {
        return { body: source.slice(start + 1, i), end: i + 1 };
      }
    }
    i += 1;
  }
  throw new Error(`unbalanced ${open} at index ${start}`);
}

/** Migrations are classes: `up()` builds the schema and `down()` undoes it. The
 *  gate must read only `up()`; a `drop index` in `down()` would otherwise erase
 *  the index the gate is checking for. */
function stripDownMethods(source) {
  let out = source;
  const pattern = /(?:override\s+)?async\s+down\s*\([^)]*\)\s*(?::\s*[^{]+)?\{/;
  for (let guard = 0; guard < 50; guard += 1) {
    const match = pattern.exec(out);
    if (!match) return out;
    const open = out.indexOf("{", match.index);
    const { end } = readBalanced(out, open);
    out = out.slice(0, match.index) + out.slice(end);
  }
  throw new Error("stripDownMethods: too many down() methods in one file");
}

/** Split on `separator` at bracket depth zero, respecting strings. */
function splitTopLevel(text, separator = ",") {
  const parts = [];
  let depth = 0;
  let quote = null;
  let current = "";
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      current += c;
      if (c === "\\") {
        current += text[i + 1] ?? "";
        i += 1;
      } else if (c === quote) {
        quote = null;
      }
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      current += c;
      continue;
    }
    if (OPENERS[c]) depth += 1;
    else if (CLOSERS.has(c)) depth -= 1;
    if (c === separator && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += c;
  }
  parts.push(current);
  return parts;
}

function walk(dir, predicate, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, predicate, out);
    else if (predicate(full)) out.push(full);
  }
  return out;
}

const fromRoot = (root, path) => relative(root, path).split(sep).join("/");

/* ------------------------------------------------------------------------- *
 * Shared contract tuples (model.enum([...QUOTE_STATUSES]) resolves here).
 * ------------------------------------------------------------------------- */

function loadContractTuples(root) {
  const tuples = new Map();
  const files = walk(join(root, "packages/contracts/src"), (f) => f.endsWith(".ts"));
  for (const file of files) {
    const source = stripComments(readFileSync(file, "utf8"));
    const pattern = /export\s+const\s+([A-Z][A-Z0-9_]*)\s*=\s*\[/g;
    let match;
    while ((match = pattern.exec(source)) !== null) {
      const arrayStart = source.indexOf("[", match.index);
      const { body } = readBalanced(source, arrayStart);
      const values = [];
      for (const part of splitTopLevel(body)) {
        const literal = /^\s*(?:"([^"]*)"|'([^']*)')\s*$/.exec(part);
        if (literal) values.push(literal[1] ?? literal[2]);
        else if (part.trim().length > 0 && !/^\s*\.\.\./.test(part)) {
          // An expression inside a tuple: the model parser refuses to guess.
          values.push(`<expr:${part.trim()}>`);
        }
      }
      const previous = tuples.get(match[1]);
      if (previous && JSON.stringify(previous) !== JSON.stringify(values)) {
        throw new Error(
          `contract tuple ${match[1]} is declared twice with different values`,
        );
      }
      tuples.set(match[1], values);
    }
  }
  return tuples;
}

/* ------------------------------------------------------------------------- *
 * DML models.
 * ------------------------------------------------------------------------- */

const RELATION_TYPES = new Set([
  "belongsTo",
  "hasMany",
  "hasOne",
  "manyToMany",
]);

function parseModelFile(file, source, tuples, problems) {
  const clean = stripComments(source);
  const pattern = /model\.define\(\s*"([^"]+)"\s*,\s*\{/g;
  const match = pattern.exec(clean);
  if (!match) {
    problems.push(`${file}: no model.define("<table>", { ... }) found`);
    return null;
  }
  const braceStart = clean.indexOf("{", match.index);
  const { body } = readBalanced(clean, braceStart);
  const fields = new Map();

  for (const chunk of splitTopLevel(body)) {
    const field = /^\s*([A-Za-z_][\w]*)\s*:\s*([\s\S]*)$/.exec(chunk);
    if (!field) continue;
    const name = field[1];
    const rest = field[2];
    const typeMatch = /model\s*\.\s*([A-Za-z]+)\s*\(/.exec(rest);
    if (!typeMatch) continue;
    const type = typeMatch[1];
    const info = {
      name,
      type,
      relation: RELATION_TYPES.has(type),
      nullable: /\.nullable\(\)/.test(rest),
      unique: /\.unique\(\)/.test(rest),
      primaryKey: /\.primaryKey\(\)/.test(rest),
      enumValues: null,
      literalDefault: undefined,
    };

    if (type === "enum") {
      const enumStart = rest.indexOf("(", typeMatch.index);
      const { body: enumBody } = readBalanced(rest, enumStart);
      const arrayStart = enumBody.indexOf("[");
      if (arrayStart === -1) {
        problems.push(`${file}: ${name} enum has no array`);
      } else {
        const { body: arrayBody } = readBalanced(enumBody, arrayStart);
        const values = [];
        for (const item of splitTopLevel(arrayBody)) {
          const literal = /^\s*(?:"([^"]*)"|'([^']*)')\s*$/.exec(item);
          if (literal) {
            values.push(literal[1] ?? literal[2]);
            continue;
          }
          const spread = /^\s*\.\.\.\s*([A-Za-z_][\w]*)\s*$/.exec(item);
          if (spread) {
            const tuple = tuples.get(spread[1]);
            if (!tuple) {
              problems.push(
                `${file}: ${name} spreads ${spread[1]}, which is not an exported contract tuple`,
              );
            } else {
              values.push(...tuple);
            }
            continue;
          }
          if (item.trim()) {
            problems.push(
              `${file}: ${name} enum contains an unresolvable expression: ${item.trim()}`,
            );
          }
        }
        info.enumValues = values;
      }
    }

    const defaultMatch =
      /\.default\(\s*(?:"([^"]*)"|'([^']*)'|(-?\d+(?:\.\d+)?)|(true|false))\s*\)/.exec(
        rest,
      );
    if (defaultMatch) {
      if (defaultMatch[1] !== undefined) info.literalDefault = defaultMatch[1];
      else if (defaultMatch[2] !== undefined) info.literalDefault = defaultMatch[2];
      else if (defaultMatch[3] !== undefined)
        info.literalDefault = Number(defaultMatch[3]);
      else info.literalDefault = defaultMatch[4] === "true";
    }

    fields.set(name, info);
  }

  return { table: match[1], fields };
}

/* ------------------------------------------------------------------------- *
 * Committed MikroORM snapshots.
 *
 * `.snapshot-<module>.json` is what `medusa db:generate` diffs the models
 * against; it is written by the generator and committed with the migration.
 * Shape (MikroORM 6): `{ tables: [ { name, columns: { <col>: { type,
 * nullable, default, unique, enumItems } }, indexes: [ { keyName, expression } ],
 * checks: [...] } ] }`.
 * ------------------------------------------------------------------------- */

function loadSnapshot(root, moduleName, problems) {
  const migrations = join(
    root,
    "apps/medusa/src/modules",
    moduleName,
    "migrations",
  );
  let files;
  try {
    files = readdirSync(migrations).filter(
      (f) => f.startsWith(".snapshot-") && f.endsWith(".json"),
    );
  } catch {
    return null;
  }
  if (files.length === 0) return null;
  if (files.length > 1) {
    problems.push(
      `module ${moduleName}: more than one snapshot file (${files.join(", ")})`,
    );
    return null;
  }
  const path = join(migrations, files[0]);
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    problems.push(
      `${fromRoot(root, path)}: unreadable snapshot (${error?.message ?? error})`,
    );
    return null;
  }
  const tables = new Map();
  for (const table of parsed.tables ?? []) {
    if (!table?.name) continue;
    tables.set(table.name, {
      columns: new Map(Object.entries(table.columns ?? {})),
      indexes: Array.isArray(table.indexes) ? table.indexes : [],
    });
  }
  return { path: fromRoot(root, path), tables };
}

const normalizeDefault = (value) => {
  if (value === undefined || value === null) return undefined;
  let text = String(value).trim();
  if (text === "") return undefined;
  const quoted = /^'(.*)'$/.exec(text);
  if (quoted) text = quoted[1];
  return text;
};

/* ------------------------------------------------------------------------- *
 * Migrations: only the parts this gate needs — quoted identifiers and the
 * ordered index definitions. Column *types* are deliberately not parsed here;
 * the snapshot owns the column shape and the SQL is read for presence.
 * ------------------------------------------------------------------------- */

function readModuleMigrations(dir) {
  let files = [];
  try {
    files = readdirSync(dir)
      .filter((f) => f.endsWith(".ts"))
      .sort();
  } catch {
    return { files: [], text: "", indexes: new Map() };
  }

  let text = "";
  const indexes = new Map();

  for (const file of files) {
    const source = stripDownMethods(
      stripComments(readFileSync(join(dir, file), "utf8")),
    );
    text += `\n${source}`;

    // Index definitions in execution order. A later `drop index` removes the
    // name, so a "drop + recreate" pair resolves to its last definition.
    const indexPattern =
      /(create\s+(unique\s+)?index\s+(?:if\s+not\s+exists\s+)?"([^"]+)"\s+on\s+"([^"]+)"\s*\(([^)]*)\)\s*(?:where\s+([^;]*?))?;)|(drop\s+index\s+(?:if\s+exists\s+)?"([^"]+)")/gi;
    for (const match of source.matchAll(indexPattern)) {
      if (match[8]) {
        indexes.delete(match[8]);
        continue;
      }
      const columns = match[5]
        .split(",")
        .map((column) => column.trim().replace(/^"|"$/g, ""))
        .filter(Boolean);
      indexes.set(match[3], {
        name: match[3],
        table: match[4],
        unique: Boolean(match[2]),
        columns,
        where: (match[6] ?? "").replace(/\s+/g, " ").trim(),
        file,
      });
    }
  }

  return { files, text, indexes };
}

/* ------------------------------------------------------------------------- *
 * The required security indexes (§8.7.4 V6).
 *
 * Each entry states the *invariant*, not the SQL: a unique index on these
 * columns whose predicate keeps the documented states out of the unique set.
 * Predicates are compared normalised, so quoting and term order may drift while
 * a changed state list fails.
 * ------------------------------------------------------------------------- */

const REQUIRED_INDEXES = [
  {
    id: "one active charge per (commission_id, purpose)",
    table: "commission_charge",
    columns: ["commission_id", "purpose"],
    where:
      "deleted_at is null and status not in ('canceled', 'expired', 'mismatch_resolved')",
  },
  {
    // Postgres permits many NULLs in a unique index, so uniqueness alone is the
    // "unique non-null" rule §8.7.4 V6 asks for; the generated index carries a
    // `deleted_at IS NULL` predicate and no `IS NOT NULL` clause.
    id: "payment event dedupe key",
    table: "commission_event",
    columns: ["payment_event_key"],
  },
  {
    id: "one live quote model per (quote_id, spec_revision)",
    table: "quote_asset",
    columns: ["quote_id", "spec_revision"],
    where:
      "deleted_at is null and state not in ('rejected', 'deleted', 'expired', 'abandoned')",
  },
  {
    id: "quote analysis idempotency (asset, parser, input hash)",
    table: "quote_analysis",
    columns: ["asset_id", "parser_version", "input_sha256"],
  },
  {
    id: "one analysis row per parser job",
    table: "quote_analysis",
    columns: ["job_id"],
  },
  {
    id: "one active staff role per (user_id, role)",
    table: "staff_role_assignment",
    columns: ["user_id", "role"],
    where: "revoked_at is null and deleted_at is null",
  },
  {
    id: "one review per order line item",
    table: "review",
    columns: ["order_id", "line_item_id"],
  },
  {
    id: "one photo per review position",
    table: "review_photo",
    columns: ["review_id", "position"],
  },
];

/** Predicate comparison that ignores quoting, spacing, case and `and` term
 *  order. */
function normalizePredicate(predicate) {
  return predicate
    .toLowerCase()
    .replace(/"/g, "")
    .replace(/[()]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" and ")
    .map((term) => term.trim())
    .sort()
    .join(" and ");
}

/** The quoted values of a `not in (...)` condition, if the predicate has one. */
function notInValues(predicate) {
  const match = /not in\s*\(([^)]*)\)/i.exec(predicate);
  if (!match) return null;
  return [...match[1].matchAll(/'([^']*)'/g)]
    .map((m) => m[1])
    .sort();
}

function predicatesAgree(actual, required) {
  if (normalizePredicate(actual) === normalizePredicate(required)) return true;
  // A superset exclusion list keeps every documented state out of the unique
  // set and still satisfies the invariant; a missing one does not.
  const actualValues = notInValues(actual);
  const requiredValues = notInValues(required);
  if (!actualValues || !requiredValues) return false;
  return requiredValues.every((value) => actualValues.includes(value));
}

/* ------------------------------------------------------------------------- *
 * Comparison.
 * ------------------------------------------------------------------------- */

const AUTO_COLUMNS = new Set(["id", "created_at", "updated_at", "deleted_at"]);

const render = (values) => `[${values.join(", ")}]`;

const sameSet = (a, b) =>
  JSON.stringify([...new Set(a)].sort()) ===
  JSON.stringify([...new Set(b)].sort());

function compareModelToSnapshot(model, snapshot, migrations, problems) {
  const counts = { columns: 0, enums: 0, defaults: 0, uniques: 0 };
  const table = snapshot.tables.get(model.table);
  if (!table) {
    problems.push(
      `${model.file}: model table "${model.table}" has no table in ${snapshot.path} (stale snapshot)`,
    );
    return counts;
  }

  const expectedColumns = new Set(AUTO_COLUMNS);
  for (const field of model.fields.values()) {
    if (field.relation && field.type !== "belongsTo") continue;
    const columnName = field.type === "belongsTo" ? `${field.name}_id` : field.name;
    expectedColumns.add(columnName);
    const column = table.columns.get(columnName);
    if (!column) {
      problems.push(
        `${model.file}: field "${model.table}.${field.name}" has no column in ${snapshot.path} (stale snapshot: regenerate the module's migration)`,
      );
      continue;
    }
    if (field.type === "belongsTo") continue;
    counts.columns += 1;

    if (field.enumValues) {
      counts.enums += 1;
      const snapshotValues = (column.enumItems ?? []).filter(Boolean);
      if (!sameSet(field.enumValues, snapshotValues)) {
        problems.push(
          `${model.file}: enum drift on ${model.table}.${field.name}: model ${render(field.enumValues)} vs snapshot ${render(snapshotValues)}`,
        );
      }
    }

    if (field.literalDefault !== undefined) {
      counts.defaults += 1;
      const actual = normalizeDefault(column.default);
      if (actual !== normalizeDefault(field.literalDefault)) {
        problems.push(
          `${model.file}: default drift on ${model.table}.${field.name}: model ${JSON.stringify(field.literalDefault)} vs snapshot ${JSON.stringify(actual)}`,
        );
      }
    }

    if (field.unique) {
      counts.uniques += 1;
      const found = table.indexes.some((index) => {
        const expression = (index.expression ?? "").replace(/\s+/g, " ");
        if (!/unique/i.test(expression)) return false;
        return new RegExp(`\\("${columnName}"\\)`).test(expression);
      });
      if (!found && column.unique !== true) {
        problems.push(
          `${model.file}: field "${model.table}.${field.name}" is .unique() but ${snapshot.path} has no unique index for it`,
        );
      }
    }

    if (field.nullable && column.nullable === false) {
      problems.push(
        `${model.file}: nullability drift on ${model.table}.${field.name}: model is nullable, snapshot is NOT NULL`,
      );
    }
    if (!field.nullable && column.nullable === true) {
      problems.push(
        `${model.file}: nullability drift on ${model.table}.${field.name}: model is NOT NULL, snapshot is nullable`,
      );
    }
  }

  for (const columnName of table.columns.keys()) {
    if (expectedColumns.has(columnName)) continue;
    problems.push(
      `${model.file}: snapshot column "${model.table}.${columnName}" has no model field (stale snapshot)`,
    );
  }

  for (const index of table.indexes) {
    const keyName = index.keyName ?? "";
    if (!keyName.startsWith("IDX_") || !index.expression) continue;
    if (!migrations.indexes.has(keyName)) {
      problems.push(
        `${model.file}: snapshot index "${keyName}" on ${model.table} is not created by any migration for this module`,
      );
    }
  }

  return counts;
}

function main() {
  const { root } = parseArgs(process.argv.slice(2));
  const problems = [];
  const tuples = loadContractTuples(root);
  const modulesRoot = join(root, "apps/medusa/src/modules");

  let moduleNames = [];
  try {
    moduleNames = readdirSync(modulesRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    console.error("FAIL no modules under apps/medusa/src/modules");
    process.exit(2);
  }

  const totals = { tables: 0, columns: 0, enums: 0, defaults: 0, uniques: 0 };
  let snapshotModules = 0;
  let textOnlyModules = 0;
  const allIndexes = new Map();

  for (const moduleName of moduleNames) {
    const modelsDir = join(modulesRoot, moduleName, "models");
    let hasModels = false;
    try {
      hasModels = statSync(modelsDir).isDirectory();
    } catch {
      hasModels = false;
    }
    if (!hasModels) continue;

    const migrations = readModuleMigrations(
      join(modulesRoot, moduleName, "migrations"),
    );
    for (const [name, index] of migrations.indexes) allIndexes.set(name, index);

    if (migrations.files.length === 0) {
      problems.push(`module ${moduleName}: models exist but no migration files`);
      continue;
    }

    const models = [];
    for (const file of walk(modelsDir, (f) => f.endsWith(".ts"))) {
      const parsed = parseModelFile(
        fromRoot(root, file),
        readFileSync(file, "utf8"),
        tuples,
        problems,
      );
      if (parsed) models.push({ ...parsed, file: fromRoot(root, file) });
    }

    // Layer 2: every model table and column must appear in this module's own
    // migration SQL, whatever the snapshot says.
    for (const model of models) {
      totals.tables += 1;
      if (!migrations.text.includes(`"${model.table}"`)) {
        problems.push(
          `${model.file}: table "${model.table}" is not created by a ${moduleName} migration`,
        );
      }
      for (const field of model.fields.values()) {
        if (field.relation && field.type !== "belongsTo") continue;
        const columnName =
          field.type === "belongsTo" ? `${field.name}_id` : field.name;
        if (!migrations.text.includes(`"${columnName}"`)) {
          problems.push(
            `${model.file}: field "${model.table}.${field.name}" never appears as column "${columnName}" in a ${moduleName} migration`,
          );
        }
      }
    }

    // Layer 1: the model against the committed snapshot.
    const snapshot = loadSnapshot(root, moduleName, problems);
    if (!snapshot) {
      textOnlyModules += 1;
      continue;
    }
    snapshotModules += 1;
    for (const model of models) {
      const counts = compareModelToSnapshot(model, snapshot, migrations, problems);
      totals.columns += counts.columns;
      totals.enums += counts.enums;
      totals.defaults += counts.defaults;
      totals.uniques += counts.uniques;
    }
  }

  // Layer 3: the supplemental security indexes, from the migrations in order.
  // Several indexes may cover the same columns (a lookup index and a unique
  // guard), so every candidate is considered: the invariant is satisfied when
  // *one* of them is unique with a predicate that agrees.
  for (const required of REQUIRED_INDEXES) {
    const candidates = [...allIndexes.values()].filter(
      (index) =>
        index.table === required.table &&
        required.columns.every((column) => index.columns.includes(column)),
    );
    if (candidates.length === 0) {
      problems.push(
        `missing required security index: ${required.id} on ${required.table}(${required.columns.join(", ")})`,
      );
      continue;
    }
    const matches = candidates.filter(
      (index) =>
        index.unique &&
        (!required.where || predicatesAgree(index.where, required.where)),
    );
    if (matches.length > 0) continue;
    const uniqueCandidate = candidates.find((index) => index.unique);
    if (!uniqueCandidate) {
      problems.push(
        `required index for ${required.id} on ${required.table} is not unique (${candidates.map((c) => c.name).join(", ")})`,
      );
      continue;
    }
    problems.push(
      `required index "${uniqueCandidate.name}" on ${required.table} has the wrong predicate for ${required.id}: got "${uniqueCandidate.where || "(none)"}", want "${required.where}"`,
    );
  }

  if (problems.length > 0) {
    for (const problem of problems) console.error(`FAIL ${problem}`);
    console.error(
      `\n${problems.length} drift problem(s): a model, its snapshot and its migration disagree.`,
    );
    console.error(
      "Regenerate the module migration and its snapshot (medusa db:generate), keep its supplemental SQL, and re-run.",
    );
    process.exit(1);
  }

  console.log(
    `ok   model tables exist in their module migrations (${totals.tables} tables)`,
  );
  console.log(
    `ok   models match committed snapshots (${snapshotModules} modules, ${totals.columns} columns, ${totals.enums} enums, ${totals.defaults} defaults, ${totals.uniques} uniques)`,
  );
  if (textOnlyModules > 0) {
    console.log(
      `ok   ${textOnlyModules} module(s) without a snapshot checked against migration text`,
    );
  }
  console.log(
    `ok   supplemental security indexes present (${REQUIRED_INDEXES.length}/${REQUIRED_INDEXES.length}, unique, predicates intact)`,
  );
}

try {
  main();
} catch (error) {
  console.error(`FAIL migration drift check could not run: ${error?.message ?? error}`);
  process.exit(2);
}
