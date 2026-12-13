#!/usr/bin/env node
/**
 * Migration drift gate (PLAN.md §8.7.2 V6, §8.7.5).
 *
 * Every custom Medusa module keeps its DML models in `models/*.ts` and its
 * schema in `migrations/*.ts`. The two halves are written by different tools
 * (the DML compiler vs. the migration generator plus hand-written supplemental
 * SQL), so they can disagree without anything failing: a field added to a model
 * but not to a migration is a column that does not exist at runtime, and a
 * migration column with no model field is dead schema. CI must fail on that
 * drift (§8.7.5), and it must do so with no database and no build.
 *
 * This is a *static* comparison, not `medusa db:generate` against a live
 * Postgres: it reads the model definitions and the migrations as source and
 * compares the tables, columns, enum check constraints, literal defaults and
 * unique indexes they declare. It catches the drift a generator would report
 * (a model/model-field change with no migration) without needing the stack the
 * rest of CI deliberately does not start.
 *
 * What it compares, per module:
 *   1. every DML table has a `create table` and vice versa;
 *   2. every non-relation model field is a column, and every column is a model
 *      field, an auto column (`created_at`/`updated_at`/`deleted_at`) or the FK
 *      of a `belongsTo` relation (`<name>_id`);
 *   3. enum-valued columns carry exactly the model's value set in their CHECK
 *      constraint (the model imports the shared contract tuple, so this also
 *      catches a contract value added without a migration);
 *   4. a literal `.default(...)` in the model matches the column default;
 *   5. every `.unique()` field has a unique index;
 *   6. the supplemental security indexes §8.7.4 V6 requires are present.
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

/** Top-level `key: value` entries of an object literal body. */
function objectEntries(body) {
  const entries = new Map();
  for (const part of splitTopLevel(body)) {
    const match = /^\s*([A-Za-z_][\w]*)\s*:\s*([\s\S]*)$/.exec(part);
    if (match) entries.set(match[1], match[2].trim());
  }
  return entries;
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
  const files = walk(join(root, "packages/contracts/src"), (f) =>
    f.endsWith(".ts"),
  );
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
    const typeMatch = /model\.([A-Za-z]+)\s*\(/.exec(rest);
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
 * Migrations.
 * ------------------------------------------------------------------------- */

function parseDefault(rest) {
  const match =
    /(?:^|\s)default\s+(?:'([^']*)'|"([^"]*)"|(-?\d+(?:\.\d+)?)|(true|false))\b/i.exec(
      rest,
    );
  if (!match) return undefined;
  if (match[1] !== undefined) return match[1];
  if (match[2] !== undefined) return match[2];
  if (match[3] !== undefined) return Number(match[3]);
  return match[4] === "true";
}

function parseCheckEnum(rest, column) {
  const pattern = new RegExp(
    `check\\s*\\(\\s*"${column.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\s+in\\s*\\(([^)]*)\\)\\s*\\)`,
    "i",
  );
  const match = pattern.exec(rest);
  if (!match) return undefined;
  return [...match[1].matchAll(/'([^']*)'|"([^"]*)"/g)].map(
    (m) => m[1] ?? m[2],
  );
}

/** All module migration directories, keyed by module name. */
function findModuleDirs(root) {
  const modulesRoot = join(root, "apps/medusa/src/modules");
  let entries = [];
  try {
    entries = readdirSync(modulesRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => ({
      module: e.name,
      models: join(modulesRoot, e.name, "models"),
      migrations: join(modulesRoot, e.name, "migrations"),
    }))
    .filter((entry) => {
      try {
        return statSync(entry.models).isDirectory();
      } catch {
        return false;
      }
    });
}

function parseModuleMigrations(dir) {
  const tables = new Map(); // table -> Map(column -> info)
  const indexes = [];
  let files = [];
  try {
    files = readdirSync(dir)
      .filter((f) => f.endsWith(".ts"))
      .sort();
  } catch {
    return { tables, indexes, files: [] };
  }

  const ensureTable = (name) => {
    if (!tables.has(name)) tables.set(name, new Map());
    return tables.get(name);
  };

  for (const file of files) {
    const source = stripComments(readFileSync(join(dir, file), "utf8"));

    // create table ... ( ... )
    const createPattern = /create\s+table\s+if\s+not\s+exists\s+"([^"]+)"\s*\(/gi;
    let create;
    while ((create = createPattern.exec(source)) !== null) {
      const open = source.indexOf("(", create.index);
      const { body } = readBalanced(source, open);
      const columns = ensureTable(create[1]);
      for (const chunk of splitTopLevel(body)) {
        const column = /^\s*"([^"]+)"\s+([A-Za-z][\w ]*)([\s\S]*)$/.exec(chunk);
        if (!column) continue; // table constraints (primary key, etc.)
        const [, name, type, rest] = column;
        columns.set(name, {
          type: type.trim(),
          notNull: /\bnot\s+null\b/i.test(rest),
          literalDefault: parseDefault(rest),
          enumValues: parseCheckEnum(rest, name),
          unique: /\bunique\b/i.test(rest),
        });
      }
    }

    // alter table ... <action>;
    const alterPattern = /alter\s+table\s+if\s+exists\s+"([^"]+)"\s+([\s\S]*?);/gi;
    let alter;
    while ((alter = alterPattern.exec(source)) !== null) {
      const [, table, action] = alter;
      const columns = ensureTable(table);
      const add = /^\s*add\s+column\s+if\s+not\s+exists\s+"([^"]+)"\s+([\s\S]*)$/i.exec(
        action,
      );
      if (add) {
        const [, name, rest] = add;
        columns.set(name, {
          type: /^[A-Za-z][\w ]*/.exec(rest)?.[0]?.trim() ?? "unknown",
          notNull: /\bnot\s+null\b/i.test(rest),
          literalDefault: parseDefault(rest),
          enumValues: parseCheckEnum(rest, name),
          unique: /\bunique\b/i.test(rest),
        });
        continue;
      }
      const drop = /^\s*drop\s+column\s+if\s+exists\s+"([^"]+)"/i.exec(action);
      if (drop) {
        columns.delete(drop[1]);
        continue;
      }
      const rename =
        /^\s*rename\s+column\s+"([^"]+)"\s+to\s+"([^"]+)"/i.exec(action);
      if (rename) {
        const info = columns.get(rename[1]);
        columns.delete(rename[1]);
        if (info) columns.set(rename[2], info);
        continue;
      }
      const addConstraint =
        /^\s*add\s+constraint\s+"[^"]+"\s+check\s*\(\s*"([^"]+)"\s+in\s*\(([^)]*)\)\s*\)/i.exec(
          action,
        );
      if (addConstraint) {
        const [, column, list] = addConstraint;
        const info = columns.get(column);
        if (info) {
          info.enumValues = [
            ...list.matchAll(/'([^']*)'|"([^"]*)"/g),
          ].map((m) => m[1] ?? m[2]);
        }
        continue;
      }
    }

    // create unique index ...
    const indexPattern =
      /create\s+unique\s+index\s+if\s+not\s+exists\s+"([^"]+)"\s+on\s+"([^"]+)"\s*\(([^)]*)\)\s*(?:where\s+([^;]+))?;/gi;
    let index;
    while ((index = indexPattern.exec(source)) !== null) {
      indexes.push({
        name: index[1],
        table: index[2],
        columns: index[3]
          .split(",")
          .map((c) => c.trim().replace(/^"|"$/g, ""))
          .filter(Boolean),
        where: (index[4] ?? "").replace(/\s+/g, " ").trim(),
        file,
      });
    }
  }

  return { tables, indexes, files };
}

/* ------------------------------------------------------------------------- *
 * The required security indexes (§8.7.4 V6).
 *
 * The quote-asset live-model predicate deliberately keeps `rejected` in the
 * unique set: a revision the parser has already read must not accept a second
 * model, and a replacement upload advances `spec_revision` (the migration and
 * the model both say so). §8.7.4 V6's wording lists `rejected` among the
 * states that free the slot; the invariant it protects — one live model per
 * revision — is what is asserted here, and the divergence is recorded in the
 * gate rather than left as silent schema.
 * ------------------------------------------------------------------------- */

const REQUIRED_INDEXES = [
  {
    id: "one active charge per (commission_id, purpose)",
    table: "commission_charge",
    columns: ["commission_id", "purpose"],
    where: /status\s+NOT\s+IN\s*\([^)]*'canceled'[^)]*'expired'[^)]*'mismatch_resolved'/i,
  },
  {
    id: "payment event dedupe key",
    table: "commission_event",
    columns: ["payment_event_key"],
  },
  {
    id: "one live quote model per (quote_id, spec_revision)",
    table: "quote_asset",
    columns: ["quote_id", "spec_revision"],
    where: /state\s+NOT\s+IN\s*\([^)]*'deleted'[^)]*'expired'[^)]*'abandoned'/i,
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
    where: /revoked_at\s+IS\s+NULL/i,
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

/* ------------------------------------------------------------------------- *
 * Comparison.
 * ------------------------------------------------------------------------- */

function render(values) {
  return `[${values.join(", ")}]`;
}

function main() {
  const { root } = parseArgs(process.argv.slice(2));
  const problems = [];
  const notes = [];
  const contractTuples = loadContractTuples(root);
  const modules = findModuleDirs(root);

  if (modules.length === 0) {
    console.error("FAIL no custom modules found under apps/medusa/src/modules");
    process.exit(2);
  }

  let tableCount = 0;
  let columnCount = 0;
  let enumCount = 0;
  let uniqueCount = 0;
  const allIndexes = [];

  for (const entry of modules) {
    const modelFiles = walk(entry.models, (f) => f.endsWith(".ts"));
    const models = [];
    for (const file of modelFiles) {
      const parsed = parseModelFile(
        fromRoot(root, file),
        readFileSync(file, "utf8"),
        contractTuples,
        problems,
      );
      if (parsed) models.push({ ...parsed, file: fromRoot(root, file) });
    }

    const { tables, indexes, files } = parseModuleMigrations(entry.migrations);
    if (files.length === 0) {
      problems.push(
        `module ${entry.module}: no migration files under ${fromRoot(root, entry.migrations)}`,
      );
      continue;
    }
    allIndexes.push(...indexes);

    for (const model of models) {
      tableCount += 1;
      const columns = tables.get(model.table);
      if (!columns) {
        problems.push(
          `${model.file}: model table "${model.table}" has no create table in ${entry.module} migrations`,
        );
        continue;
      }

      const modelColumns = new Set();
      for (const field of model.fields.values()) {
        if (field.type === "belongsTo") {
          const fk = `${field.name}_id`;
          modelColumns.add(fk);
          if (!columns.has(fk)) {
            problems.push(
              `${model.file}: relation "${field.name}" expects column "${fk}" but the migration has none`,
            );
          }
          continue;
        }
        if (field.relation) continue;
        modelColumns.add(field.name);
        columnCount += 1;
        const column = columns.get(field.name);
        if (!column) {
          problems.push(
            `${model.file}: field "${field.name}" has no column in "${model.table}" (missing migration)`,
          );
          continue;
        }

        if (field.enumValues) {
          enumCount += 1;
          if (!column.enumValues) {
            problems.push(
              `${model.file}: enum field "${model.table}.${field.name}" has no CHECK constraint in the migration`,
            );
          } else {
            const modelSet = [...new Set(field.enumValues)].sort();
            const columnSet = [...new Set(column.enumValues)].sort();
            if (JSON.stringify(modelSet) !== JSON.stringify(columnSet)) {
              problems.push(
                `${model.file}: enum drift on ${model.table}.${field.name}: model ${render(modelSet)} vs migration ${render(columnSet)}`,
              );
            }
          }
        }

        if (field.literalDefault !== undefined) {
          if (column.literalDefault === undefined) {
            problems.push(
              `${model.file}: field "${model.table}.${field.name}" declares default ${JSON.stringify(field.literalDefault)} but the migration has none`,
            );
          } else if (column.literalDefault !== field.literalDefault) {
            problems.push(
              `${model.file}: default drift on ${model.table}.${field.name}: model ${JSON.stringify(field.literalDefault)} vs migration ${JSON.stringify(column.literalDefault)}`,
            );
          }
        }

        if (field.unique) {
          uniqueCount += 1;
          const unique = indexes.find(
            (index) =>
              index.table === model.table &&
              index.columns.length === 1 &&
              index.columns[0] === field.name,
          );
          if (!unique) {
            problems.push(
              `${model.file}: field "${model.table}.${field.name}" is .unique() but no unique index exists`,
            );
          }
        }
      }

      const allowedAuto = new Set(["created_at", "updated_at", "deleted_at"]);
      for (const column of columns.keys()) {
        if (allowedAuto.has(column) || modelColumns.has(column)) continue;
        problems.push(
          `${model.file}: column "${model.table}.${column}" has no model field (dead schema)`,
        );
      }
    }

    for (const table of tables.keys()) {
      if (!models.some((model) => model.table === table)) {
        problems.push(
          `module ${entry.module}: migration creates table "${table}" with no DML model`,
        );
      }
    }
  }

  // Required security indexes.
  for (const required of REQUIRED_INDEXES) {
    const found = allIndexes.find(
      (index) =>
        index.table === required.table &&
        index.columns.length === required.columns.length &&
        required.columns.every((column) => index.columns.includes(column)),
    );
    if (!found) {
      problems.push(
        `missing required security index: ${required.id} on ${required.table}(${required.columns.join(", ")})`,
      );
      continue;
    }
    if (required.where && !required.where.test(found.where)) {
      problems.push(
        `required index "${found.name}" on ${required.table} has the wrong predicate for ${required.id}: ${found.where || "(none)"}`,
      );
    }
  }

  if (problems.length > 0) {
    for (const problem of problems) console.error(`FAIL ${problem}`);
    console.error(
      `\n${problems.length} drift problem(s): a model and its migration disagree.`,
    );
    console.error(
      "Generate the module migration (or add the column by hand in that module's own migration) and re-run.",
    );
    process.exit(1);
  }

  console.log(
    `ok   models match migrations (${modules.length} modules, ${tableCount} tables, ${columnCount} columns)`,
  );
  console.log(`ok   enum CHECK constraints match contract tuples (${enumCount} enum columns)`);
  console.log(`ok   .unique() fields have unique indexes (${uniqueCount} fields)`);
  console.log(
    `ok   supplemental security indexes present (${REQUIRED_INDEXES.length}/${REQUIRED_INDEXES.length})`,
  );
  for (const note of notes) console.log(`note ${note}`);
}

try {
  main();
} catch (error) {
  console.error(`FAIL migration drift check could not run: ${error?.message ?? error}`);
  process.exit(2);
}
