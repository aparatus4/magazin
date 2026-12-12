/**
 * The studio wordmark ("3D Print Studio").
 *
 * The supplied artwork is a single-colour SVG, so it is used as a mask rather
 * than an <img>: the shape is painted with `currentColor`, which lets the same
 * file sit on the ivory header and the ink footer without a second asset or a
 * CSS filter. The source lives at public/brand/3d-print-studio.svg.
 */
export function Wordmark({ className }: { className?: string }) {
  return <span className={className ?? "wordmark"} role="img" aria-label="3D Print Studio" />;
}
