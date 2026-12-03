export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      className={className ?? "brand-mark"}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
    >
      <path d="M16 2.8 29.2 10 16 17.2 2.8 10 16 2.8Z" fill="currentColor" />
      <path
        d="M2.8 15.2 16 22.4 29.2 15.2"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.7"
      />
      <path
        d="M2.8 20.7 16 27.9 29.2 20.7"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.34"
      />
    </svg>
  );
}
