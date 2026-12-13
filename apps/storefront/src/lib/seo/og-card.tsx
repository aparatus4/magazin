import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { clampText, OG_IMAGE_SIZE } from "./og-text";

/**
 * The generated social card (§9.8 item 9).
 *
 * One renderer for every route's `opengraph-image`, so a product, a case study
 * and the share card of the site itself cannot drift into three layouts.
 *
 * Two deliberate choices:
 *
 * - **The typography is the site's own.** `Instrument Serif` italic carries the
 *   headline and `Inter Tight` the small type, exactly as `tokens.css` does, so
 *   a shared link looks like the page it opens. satori (the renderer behind
 *   `ImageResponse`) cannot read the repo's `.woff2` files, so the same typefaces
 *   are committed as `.ttf` in `public/fonts/og/` — decompressed from the files
 *   beside them, not a second, hand-picked family.
 * - **The copy is message copy.** Routes pass the strings the site already
 *   renders (`Footer.blurb`, the product title, the project title); the card
 *   never invents a claim about the piece.
 */

export const OG_CONTENT_TYPE = "image/png";
export { OG_IMAGE_SIZE };

const FONT_DIR = join(process.cwd(), "public", "fonts", "og");

const PAPER = "#faf9f6";
const INK = "#161613";
const MUTED = "#74716a";
const ACCENT = "#dd5a2e";
const LINE = "rgba(22, 22, 19, 0.18)";

type CardFont = {
  name: string;
  data: Buffer;
  weight: 400;
  style: "normal" | "italic";
};

let fontsPromise: Promise<CardFont[]> | undefined;

/** Read the four faces once per process; a card is rendered per request. */
function loadFonts(): Promise<CardFont[]> {
  fontsPromise ??= Promise.all([
    readFile(join(FONT_DIR, "inter-tight-latin.ttf")),
    readFile(join(FONT_DIR, "inter-tight-italic-latin.ttf")),
    readFile(join(FONT_DIR, "instrument-serif-latin.ttf")),
    readFile(join(FONT_DIR, "instrument-serif-italic-latin.ttf")),
  ]).then(([sans, sansItalic, serif, serifItalic]) => [
    { name: "Inter Tight", data: sans, weight: 400, style: "normal" },
    { name: "Inter Tight", data: sansItalic, weight: 400, style: "italic" },
    { name: "Instrument Serif", data: serif, weight: 400, style: "normal" },
    { name: "Instrument Serif", data: serifItalic, weight: 400, style: "italic" },
  ]);

  return fontsPromise;
}

export interface OgCardInput {
  /** Small uppercased line: the page's own label ("The Portrait Studio"). */
  eyebrow: string;
  /** The headline. Serif italic, clamped to what fits. */
  title: string;
  /** One line of context, already localized. */
  footnote: string;
}

export async function ogCard({
  eyebrow,
  title,
  footnote,
}: OgCardInput): Promise<ImageResponse> {
  const fonts = await loadFonts();

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          background: PAPER,
          padding: "64px 72px 56px",
          fontFamily: "Inter Tight",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div
            style={{
              display: "flex",
              fontSize: 26,
              letterSpacing: 12,
              color: INK,
            }}
          >
            3D Print Studio
          </div>
          <div
            style={{
              display: "flex",
              fontSize: 18,
              letterSpacing: 4,
              textTransform: "uppercase",
              color: MUTED,
            }}
          >
            {clampText(eyebrow, 46)}
          </div>
        </div>

        <div
          style={{
            display: "flex",
            maxWidth: 960,
            fontFamily: "Instrument Serif",
            fontStyle: "italic",
            fontSize: 76,
            lineHeight: 1.1,
            color: INK,
          }}
        >
          {clampText(title, 120)}
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderTop: `1px solid ${LINE}`,
            paddingTop: 24,
          }}
        >
          <div style={{ display: "flex", fontSize: 22, color: MUTED }}>
            {clampText(footnote, 96)}
          </div>
          <div
            style={{
              display: "flex",
              width: 56,
              height: 8,
              borderRadius: 4,
              background: ACCENT,
            }}
          />
        </div>
      </div>
    ),
    {
      ...OG_IMAGE_SIZE,
      fonts,
    },
  );
}
