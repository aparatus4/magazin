/**
 * Text rules for the storefront's generated social cards (§9.8 item 9).
 *
 * Pure module on purpose: no `next/*`, no `node:fs`, no `server-only`, so
 * `node --test` can cover the rules — the card renders message copy that the
 * site already ships, and the one thing worth pinning is that markup in a
 * message string never reaches an image as literal `<em>` text.
 */

/** The card is 1200×630, the size every network crops from without scaling. */
export const OG_IMAGE_SIZE = { width: 1200, height: 630 } as const;

/** Strip the inline markup the messages files use for emphasis. */
export function cardText(value: string): string {
  return value
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** A headline fits the card; a paragraph does not. Cut on a word boundary. */
export function clampText(value: string, max: number): string {
  const plain = cardText(value);
  if (plain.length <= max) return plain;

  const cut = plain.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  const trimmed = (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(
    /[.,;:—-]$/,
    "",
  );

  return `${trimmed}…`;
}
