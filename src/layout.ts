// ── v1.3.1 layout rules (360dp-safe) ────────────────────────────────────────
// The phone report was “Settings / Supabase screen does not fit — buttons cut or
// hidden”. Two real causes:
//   1. the cloud-backup setup screen had NO scroll container at all, so on a
//      360×640 phone the last card and its buttons sat below the fold with no
//      way to reach them;
//   2. rows of buttons/inputs had fixed proportions with no `minWidth: 0`, so a
//      long label (a URL, a key, “Save backend keys”) pushed a sibling off the
//      right edge instead of shrinking or wrapping.
//
// The rules below are the single source of truth for spacing, and the mock
// suites assert them against every screen. All values are in dp.

/** Horizontal page padding used everywhere. */
export const SCREEN_PAD = 16;
/** Height of the bottom navigation bar (the floating pill). */
export const BOTTOM_NAV_HEIGHT = 62;
/** Extra breathing room so a button never touches the nav bar. */
export const BOTTOM_NAV_GAP = 24;
/** Bottom padding a scrolling screen must add: nav bar + gap + safe area. */
export function screenBottomPad(insetBottom = 0): number {
  return BOTTOM_NAV_HEIGHT + BOTTOM_NAV_GAP + Math.max(0, Math.round(Number(insetBottom) || 0));
}
/** Minimum tappable size (Android/Material + iOS HIG agree). */
export const MIN_TOUCH = 44;
/** The narrowest phone we support — every layout is checked at this width. */
export const NARROW_WIDTH = 360;
/** Nothing on screen may be wider than the window; this is the audit ceiling. */
export const MAX_FIXED_WIDTH = 360;

export interface LayoutMetrics {
  width: number;
  height: number;
  /** 360dp phone (or narrower). */
  narrow: boolean;
  /** Two buttons still fit side by side? */
  twoUp: boolean;
  /** Hero photo height for the part screen. */
  heroHeight: number;
  /** Illustration size for onboarding slides. */
  artSize: number;
  /** Max characters shown for a long URL/key before ellipsis. */
  keyChars: number;
}

/**
 * Metrics for a window width. `twoUp` goes false below 340dp so a pair of
 * buttons stacks instead of squashing their labels.
 */
export function layoutFor(width: number, height = 800): LayoutMetrics {
  const w = Math.max(240, Math.round(Number(width) || NARROW_WIDTH));
  const h = Math.max(320, Math.round(Number(height) || 800));
  const narrow = w <= NARROW_WIDTH;
  return {
    width: w,
    height: h,
    narrow,
    twoUp: w >= 340,
    heroHeight: narrow ? 220 : 260,
    artSize: Math.max(140, Math.min(230, Math.round(w * 0.5))),
    keyChars: narrow ? 22 : 30,
  };
}

/**
 * A long value (Supabase URL, anon key) shown in one line: middle-ellipsised so
 * both ends stay recognisable, with the real value never altered (the copy
 * button uses the original string).
 */
export function ellipsizeMiddle(value: string, maxChars = 30): string {
  const v = String(value || '');
  const max = Math.max(6, Math.floor(Number(maxChars) || 30));
  if (v.length <= max) return v;
  const keep = max - 1;              // one character for the ellipsis
  const head = Math.ceil(keep * 0.6);
  const tail = keep - head;
  return `${v.slice(0, head)}…${v.slice(v.length - tail)}`;
}

/**
 * Style fragment for a row of buttons/inputs that must never overflow: children
 * shrink, and the row itself is allowed to wrap on a narrow phone.
 */
export function rowStyle(narrow: boolean, gap = 8) {
  return {
    flexDirection: 'row' as const,
    flexWrap: narrow ? ('wrap' as const) : ('nowrap' as const),
    gap,
    minWidth: 0,
  };
}

/** Style fragment for a child of such a row. */
export const shrinkChild = { flex: 1, minWidth: 0, flexShrink: 1 } as const;

/** Style fragment for a horizontally scrolling strip (chips, thumbs). */
export const stripStyle = { flexGrow: 0, flexShrink: 1, minWidth: 0 } as const;
