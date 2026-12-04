/**
 * Related products and the material-library anchors that connect a product page
 * to the rest of the site (§9.8 item 8, internal linking).
 *
 * The ranking is pure and deliberately conservative: a product is related only
 * because it shares a top-level category, a collection or a material with the
 * product being read. A candidate that shares nothing is still allowed through
 * as the newest-tail fill, but the UI never calls that selection curated — the
 * band is titled "more objects from the shop", not "you may also like".
 *
 * No score is invented for analytics, popularity or stock: the store has no
 * sales history to rank with, and a fake signal would survive into production.
 */

export interface RelatedCandidate {
  id: string;
  handle: string;
  title: string;
  categoryIds: readonly string[];
  collectionId: string | null;
  materials: readonly string[];
  /** Position in the caller's source order; lower is fresher. */
  index: number;
}

export interface RelatedSubject {
  id: string;
  categoryIds: readonly string[];
  collectionId: string | null;
  materials: readonly string[];
}

/** Weights are also the tie-break order: category, then collection, then material. */
export const RELATED_WEIGHTS = {
  category: 4,
  collection: 2,
  material: 1,
} as const;

const normalize = (value: string): string => value.trim().toLowerCase();

/** Case- and whitespace-insensitive intersection, returned in subject order. */
function sharedValues(
  subjectValues: readonly string[],
  candidateValues: readonly string[],
): string[] {
  const candidateSet = new Set(candidateValues.map(normalize).filter(Boolean));

  return subjectValues
    .map(normalize)
    .filter(
      (value, index, all) => Boolean(value) && all.indexOf(value) === index,
    )
    .filter((value) => candidateSet.has(value));
}

function scoreCandidate(
  subject: RelatedSubject,
  candidate: RelatedCandidate,
): number {
  const sharedCategories = sharedValues(
    subject.categoryIds,
    candidate.categoryIds,
  ).length;
  const sharesCollection = Boolean(
    subject.collectionId && candidate.collectionId === subject.collectionId,
  );
  const sharedMaterials = sharedValues(
    subject.materials,
    candidate.materials,
  ).length;

  return (
    sharedCategories * RELATED_WEIGHTS.category +
    (sharesCollection ? RELATED_WEIGHTS.collection : 0) +
    sharedMaterials * RELATED_WEIGHTS.material
  );
}

/**
 * Rank candidates for a product and cut to `limit`.
 *
 * The subject is always excluded, a repeated candidate is counted once, and an
 * exact tie resolves on source order and then handle, so two runs over the same
 * catalogue return the same band in the same order.
 */
export function rankRelatedProducts(
  subject: RelatedSubject,
  candidates: readonly RelatedCandidate[],
  limit: number,
): RelatedCandidate[] {
  if (!Number.isInteger(limit) || limit <= 0) return [];

  const seen = new Set<string>([subject.id]);
  const scored: { candidate: RelatedCandidate; score: number }[] = [];

  for (const candidate of candidates) {
    if (!candidate || !candidate.id || seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    scored.push({ candidate, score: scoreCandidate(subject, candidate) });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.candidate.index - b.candidate.index ||
      a.candidate.handle.localeCompare(b.candidate.handle, "ro"),
  );

  return scored.slice(0, limit).map((entry) => entry.candidate);
}

export type MaterialAnchor = "resin" | "filament" | "nylon";

/**
 * Map a product's material name onto a section of `/materials`.
 *
 * The seed and the CMS use both Romanian and English names, and a material the
 * library does not describe (recycled ceramic, for instance) maps to `null` so
 * the product page prints plain text instead of a link to the wrong section.
 */
const MATERIAL_RULES: readonly (readonly [MaterialAnchor, RegExp])[] = [
  ["resin", /(^|\W)(rășin|rasin|resin)/i],
  ["nylon", /(^|\W)(nylon|nailon)/i],
  ["filament", /(^|\W)(filament|pla|petg|abs|asa)(\W|$)/i],
];

export function materialAnchor(label: string): MaterialAnchor | null {
  const value = label.trim();
  if (!value) return null;

  for (const [anchor, pattern] of MATERIAL_RULES) {
    if (pattern.test(value)) return anchor;
  }

  return null;
}
