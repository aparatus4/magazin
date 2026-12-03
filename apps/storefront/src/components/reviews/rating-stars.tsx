/**
 * The star row (§9.8 item 6).
 *
 * Deliberately dumb and server-rendered: five glyphs, filled to the rounded
 * rating, plus an accessible label. It renders **nothing** when `count` is zero
 * or the rating is unknown — a page must not show five empty stars beside "0
 * reviews", which reads as a one-star rating.
 */
export function RatingStars({
  rating,
  count,
  label,
  size = 14,
}: {
  rating: number | null;
  count: number;
  label: string;
  size?: number;
}) {
  if (count === 0 || rating === null) return null;

  const filled = Math.round(rating);

  return (
    <span className="rating-stars" role="img" aria-label={label} title={label}>
      {[1, 2, 3, 4, 5].map((position) => (
        <svg
          key={position}
          width={size}
          height={size}
          viewBox="0 0 20 20"
          aria-hidden="true"
          focusable="false"
        >
          <path
            d="M10 1.6l2.47 5.01 5.53.8-4 3.9.94 5.51L10 14.22l-4.94 2.6.94-5.51-4-3.9 5.53-.8z"
            fill={position <= filled ? "currentColor" : "none"}
            stroke="currentColor"
            strokeWidth="1"
          />
        </svg>
      ))}
    </span>
  );
}
