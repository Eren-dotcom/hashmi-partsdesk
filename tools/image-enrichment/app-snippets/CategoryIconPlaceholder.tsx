/**
 * Isolated app snippet — NOT wired into the Muse app.
 *
 * Category-icon placeholder used while the category image is enriched or
 * missing. Inline SVG (no network request), sized to the icon slot, with an
 * accessible label and a stable min-height to avoid layout shift.
 */

import * as React from "react";

export interface CategoryIconPlaceholderProps {
  /** Category label, e.g. "Engine". Used for the accessible label. */
  category: string;
  /** Icon slot size in pixels (square). */
  size?: number;
}

export function CategoryIconPlaceholder(
  props: CategoryIconPlaceholderProps,
): React.ReactElement {
  const { category, size = 48 } = props;

  return (
    <div
      role="img"
      aria-label={`${category} category icon`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        minHeight: size,
        borderRadius: 8,
        backgroundColor: "#f0f0f0",
        border: "1px solid #ddd",
      }}
    >
      <svg
        width={size * 0.6}
        height={size * 0.6}
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <rect x="3" y="3" width="18" height="18" rx="3" stroke="#bbb" strokeWidth="1.5" />
        <circle cx="9" cy="9" r="2" fill="#ccc" />
        <path d="M3 17l5-5 4 4 3-3 6 6" stroke="#ccc" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    </div>
  );
}
