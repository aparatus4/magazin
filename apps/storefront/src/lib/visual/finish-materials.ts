/**
 * Finish names → Three.js material parameters (PLAN.md §9.10 VF-8).
 *
 * A product's finish list is free text from `ProductMetaV1.finishes`, so the
 * mapping is by normalised name and never by position. A name that maps to
 * nothing is skipped: the viewer must not invent a material, and a product whose
 * finishes are all unmapped renders no viewer at all rather than a black vase.
 *
 * The values are the concept's own finish table (`legacy/src/data/catalog.ts`),
 * which is the only place these numbers were ever tuned, plus `matte`/`satin`
 * for the commission flow's two finish keys.
 */

export interface FinishMaterial {
  key: string;
  /** Display name for the picker. */
  label: string;
  /** Swatch colour for the picker. */
  swatch: string;
  color: string;
  roughness: number;
  metalness: number;
  clearcoat: number;
  transmission: number;
}

const FINISHES: Record<string, FinishMaterial> = {
  porcelain: {
    key: "porcelain",
    label: "Porcelain",
    swatch: "#f3efe6",
    color: "#f3efe6",
    roughness: 0.34,
    metalness: 0,
    clearcoat: 0.28,
    transmission: 0,
  },
  sandstone: {
    key: "sandstone",
    label: "Sandstone",
    swatch: "#cdbba4",
    color: "#cdbba4",
    roughness: 0.82,
    metalness: 0,
    clearcoat: 0,
    transmission: 0,
  },
  obsidian: {
    key: "obsidian",
    label: "Obsidian",
    swatch: "#2c2b29",
    color: "#2c2b29",
    roughness: 0.58,
    metalness: 0.05,
    clearcoat: 0.12,
    transmission: 0,
  },
  sage: {
    key: "sage",
    label: "Sage",
    swatch: "#9da98f",
    color: "#9da98f",
    roughness: 0.46,
    metalness: 0,
    clearcoat: 0.18,
    transmission: 0,
  },
  terracotta: {
    key: "terracotta",
    label: "Terracotta",
    swatch: "#b46246",
    color: "#b46246",
    roughness: 0.9,
    metalness: 0,
    clearcoat: 0,
    transmission: 0,
  },
  chrome: {
    key: "chrome",
    label: "Chrome",
    swatch: "#c9d0d2",
    color: "#c9d0d2",
    roughness: 0.16,
    metalness: 1,
    clearcoat: 0.4,
    transmission: 0,
  },
  matte: {
    key: "matte",
    label: "Matte",
    swatch: "#e8e2d6",
    color: "#e8e2d6",
    roughness: 0.86,
    metalness: 0,
    clearcoat: 0,
    transmission: 0,
  },
  satin: {
    key: "satin",
    label: "Satin",
    swatch: "#f0ece4",
    color: "#f0ece4",
    roughness: 0.36,
    metalness: 0,
    clearcoat: 0.26,
    transmission: 0,
  },
};

/** The six finish studies the materials band shows, in the concept's order. */
export const MATERIAL_STUDIES: FinishMaterial[] = [
  "porcelain",
  "sandstone",
  "obsidian",
  "sage",
  "terracotta",
  "chrome",
].map((key) => FINISHES[key]);

/** Lowercase, strip diacritics and punctuation, collapse whitespace. */
function normalise(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Resolves one free-text finish name. `"Porcelain (satin)"` resolves to
 * porcelain; an unknown name resolves to null.
 */
export function resolveFinishMaterial(raw: string): FinishMaterial | null {
  const normalised = normalise(raw);
  if (!normalised) return null;

  for (const [key, material] of Object.entries(FINISHES)) {
    if (normalised === key || normalised.startsWith(`${key} `) || normalised.endsWith(` ${key}`)) {
      return material;
    }
  }
  for (const [key, material] of Object.entries(FINISHES)) {
    if (normalised.includes(key)) return material;
  }
  return null;
}

/** Resolves a product's finish list, preserving order and dropping unknowns. */
export function resolveFinishMaterials(raw: readonly string[]): FinishMaterial[] {
  const resolved: FinishMaterial[] = [];
  for (const value of raw) {
    const material = resolveFinishMaterial(value);
    if (!material) continue;
    if (resolved.some((existing) => existing.key === material.key)) continue;
    resolved.push(material);
  }
  return resolved;
}

/** The commission flow's two finishes, in the order the brief lists them. */
export const PORTRAIT_FINISHES: Record<"matte" | "satin", FinishMaterial> = {
  matte: FINISHES.matte,
  satin: FINISHES.satin,
};

/** Portrait sizes (cm) → the study's scale. */
export const PORTRAIT_SIZE_SCALE: Record<string, number> = {
  "18": 0.88,
  "24": 1,
  "32": 1.14,
};
