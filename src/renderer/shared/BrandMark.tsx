/**
 * The app's mark, as an element of the page: gold sound bars rising from a bowl of açaí. The same drawing as
 * build/icon.svg (tests/unit/renderer/brandMark.test.tsx holds the two together). An element, not an image
 * file: the page's policy takes no data: address, and the bundler would turn a small file into one.
 * One to a page: the gradient has one name.
 */
export function BrandMark({ size }: { size: number }) {
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="0 0 80 80" aria-hidden="true">
      <defs>
        <linearGradient id="brand-night" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#3a2259" />
          <stop offset="1" stopColor="#191023" />
        </linearGradient>
      </defs>
      <rect width="80" height="80" rx="18" fill="url(#brand-night)" />
      <g fill="#f0b648">
        <rect x="25.7" y="27" width="4.6" height="11" rx="2.3" />
        <rect x="33.2" y="19" width="4.6" height="19" rx="2.3" />
        <rect x="40.7" y="12" width="4.6" height="26" rx="2.3" />
        <rect x="48.2" y="21" width="4.6" height="17" rx="2.3" />
      </g>
      <rect x="31" y="63" width="18" height="4.5" rx="2.2" fill="#d8cdb4" />
      <path d="M13 40h54a27 25 0 0 1-54 0z" fill="#f6efdf" />
      <ellipse cx="40" cy="40" rx="24" ry="5.5" fill="#4f2779" />
    </svg>
  );
}
