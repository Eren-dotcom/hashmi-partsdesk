// ── v1.2.7 image presentation ───────────────────────────────────────────────
// Catalogue photos are supplier photos of wildly different shapes (a wide
// mounting rail, a square filter, a tall shock absorber). v1.2.6 proved that
// `contain` inside a clean white box is the only honest fit: nothing is
// cropped and nothing is stretched.
//
// What was still missing was a way to LOOK at the part: tapping the photo now
// opens a fullscreen viewer with stepped zoom. This module is the pure maths +
// copy behind it, so the exact behaviour (steps, containment, captions) is
// testable without a renderer.
//
// No gesture library is used on purpose: the project ships no
// react-native-gesture-handler / reanimated, and adding native deps to fix a
// display bug is not worth the APK cost. Tap = next zoom step, which also works
// for the one-handed counter use the app is built for.

/** Zoom stops for the fullscreen viewer (1× is “fit the screen”). */
export const ZOOM_STEPS = [1, 1.75, 2.5, 4] as const;

/** Card/slot images always use this fit mode — never `cover` (that crops). */
export const IMAGE_FIT_MODE = 'contain' as const;

/** The clean background a contained photo sits on. */
export const IMAGE_FIT_BACKGROUND = '#FFFFFF';

/** Next zoom level after `current` (wraps back to 1× at the top stop). */
export function nextZoom(current: number): number {
  const steps = ZOOM_STEPS as readonly number[];
  const v = Number.isFinite(current) ? Number(current) : 1;
  const idx = steps.findIndex((s) => Math.abs(s - v) < 0.001);
  if (idx < 0) return steps[0];
  return steps[(idx + 1) % steps.length];
}

/** Label for the zoom button at the current level — always truthful. */
export function zoomLabel(current: number): string {
  const v = Number.isFinite(current) ? Number(current) : 1;
  if (v <= 1) return 'Tap photo to zoom';
  return `Zoomed ${v}× · tap for more`;
}

/**
 * Contain-fit box for a photo inside `box`, never stretching and never
 * cropping: the returned size keeps the natural aspect ratio and fits inside
 * the box. Unknown/invalid dimensions fall back to the box itself (the Image
 * component's own `contain` then does the right thing).
 */
export function containBox(
  natural: { width?: number; height?: number } | null | undefined,
  box: { width: number; height: number },
): { width: number; height: number } {
  const bw = Math.max(0, Number(box && box.width) || 0);
  const bh = Math.max(0, Number(box && box.height) || 0);
  const nw = Math.max(0, Number(natural && natural.width) || 0);
  const nh = Math.max(0, Number(natural && natural.height) || 0);
  if (!bw || !bh) return { width: 0, height: 0 };
  if (!nw || !nh) return { width: bw, height: bh };
  const scale = Math.min(bw / nw, bh / nh);
  return { width: Math.round(nw * scale), height: Math.round(nh * scale) };
}

/**
 * Caption under the fullscreen photo. Honest about what is known: the part
 * name, the photo index when there are several, and nothing invented.
 */
export function viewerCaption(opts: { name?: string; index?: number; total?: number }): string {
  const name = String((opts && opts.name) || '').trim();
  const i = Number(opts && opts.index) || 0;
  const total = Number(opts && opts.total) || 0;
  const nth = total > 1 ? `Photo ${Math.min(i + 1, total)} of ${total}` : 'Photo';
  return name ? `${name} · ${nth}` : nth;
}

/**
 * Thumbnail strip width for a hero photo — fixed so the row never jumps when a
 * photo loads late (scroll jitter was a real complaint on long lists).
 */
export const THUMB_SIZE = 62;

// ═══════════════════════════════════════════════════════════════════════════
// v1.3.1 — real gestures (pinch / pan / double-tap / swipe) for the viewer.
//
// The phone report was “zoom not working”: v1.2.7 only had tap-to-step, and the
// fullscreen viewer was rendered *inside* the multi-image branch, so a part
// with a single photo never opened one at all. Both are fixed here and in
// PhotoViewer.tsx, and every rule below is pure so the mock suite pins it.
//
// No gesture library is used: `PanResponder` ships with React Native, so there
// is no new native dependency and no APK growth.
// ═══════════════════════════════════════════════════════════════════════════

/** Zoom is clamped to this closed range at all times. */
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;
/** What a double-tap jumps to (and back from). */
export const DOUBLE_TAP_ZOOM = 2.5;
/** Movement (dp) under which a touch counts as a tap, not a drag. */
export const TAP_SLOP = 8;
/** Horizontal fraction of the screen a swipe must cover to change photo. */
export const SWIPE_FRACTION = 0.18;
/** Two taps within this window = double-tap. */
export const DOUBLE_TAP_MS = 300;

/** Clamp a pinch result into [MIN_ZOOM, MAX_ZOOM]; NaN → 1. */
export function clampZoom(scale: number): number {
  const v = Number.isFinite(scale) ? Number(scale) : 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v));
}

/** Distance between the first two touches of a pinch (0 if fewer than two). */
export function touchDistance(
  touches: ReadonlyArray<{ pageX?: number; pageY?: number }> | null | undefined,
): number {
  const t = Array.isArray(touches) ? touches : [];
  if (t.length < 2) return 0;
  const [a, b] = t;
  const dx = (Number(b.pageX) || 0) - (Number(a.pageX) || 0);
  const dy = (Number(b.pageY) || 0) - (Number(a.pageY) || 0);
  return Math.round(Math.sqrt(dx * dx + dy * dy) * 100) / 100;
}

/** Scale for an in-progress pinch: start × (current distance / start distance). */
export function pinchScale(startScale: number, startDistance: number, distance: number): number {
  const s = clampZoom(startScale);
  const d0 = Number(startDistance) || 0;
  const d = Number(distance) || 0;
  if (d0 <= 0 || d <= 0) return s;
  return clampZoom(s * (d / d0));
}

/** Zoom after a double-tap: 1× → DOUBLE_TAP_ZOOM, anything above 1× → 1×. */
export function doubleTapZoom(current: number): number {
  const v = clampZoom(current);
  return v > MIN_ZOOM + 0.01 ? MIN_ZOOM : DOUBLE_TAP_ZOOM;
}

/**
 * How far the photo may be dragged at a given zoom, so an edge can never be
 * pulled past the frame (negative/zero means “no pan possible”).
 */
export function panBounds(scale: number, viewW: number, viewH: number): { maxX: number; maxY: number } {
  const s = clampZoom(scale);
  const w = Math.max(0, Number(viewW) || 0);
  const h = Math.max(0, Number(viewH) || 0);
  if (s <= 1) return { maxX: 0, maxY: 0 };
  return {
    maxX: Math.round(((s - 1) * w) / 2),
    maxY: Math.round(((s - 1) * h) / 2),
  };
}

/** Clamp a translate offset into the pan bounds (rubber-band is not wanted). */
export function clampPan(
  offset: { x?: number; y?: number },
  scale: number,
  viewW: number,
  viewH: number,
): { x: number; y: number } {
  const { maxX, maxY } = panBounds(scale, viewW, viewH);
  const x = Math.max(-maxX, Math.min(maxX, Math.round(Number(offset && offset.x) || 0)));
  const y = Math.max(-maxY, Math.min(maxY, Math.round(Number(offset && offset.y) || 0)));
  return { x, y };
}

export type GestureOutcome = 'tap' | 'double-tap' | 'pan' | 'swipe-prev' | 'swipe-next' | 'none';

/**
 * Decide what a finished one-finger gesture meant. Order matters:
 *   a tap is a tap → double-tap when it follows another tap
 *   while zoomed, a drag is a PAN (never a photo change — that would fight the
 *   user) and a horizontal drag only becomes a swipe at 1×.
 */
export function decideGesture(input: {
  dx: number;
  dy: number;
  scale: number;
  viewW: number;
  dtMs?: number;
  sinceLastTapMs?: number | null;
}): GestureOutcome {
  const dx = Number(input.dx) || 0;
  const dy = Number(input.dy) || 0;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const scale = clampZoom(input.scale);
  const viewW = Math.max(1, Number(input.viewW) || 1);

  if (dist <= TAP_SLOP) {
    const since = input.sinceLastTapMs;
    if (since !== null && since !== undefined && since >= 0 && since <= DOUBLE_TAP_MS) return 'double-tap';
    return 'tap';
  }
  if (scale > MIN_ZOOM + 0.01) return 'pan';
  // At 1× a mostly-horizontal drag flips the photo; anything else does nothing.
  if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) >= viewW * SWIPE_FRACTION) {
    return dx < 0 ? 'swipe-next' : 'swipe-prev';
  }
  return 'none';
}

/**
 * Index after a swipe attempt. Clamped: the gallery never wraps (wrapping makes
 * a two-photo set feel like it is stuck) and a single photo stays at 0.
 */
export function stepIndex(index: number, total: number, dir: -1 | 1): number {
  const n = Math.max(0, Math.floor(Number(total) || 0));
  if (n <= 1) return 0;
  const i = Math.max(0, Math.min(n - 1, Math.floor(Number(index) || 0)));
  return Math.max(0, Math.min(n - 1, i + (dir < 0 ? -1 : 1)));
}

/** “2 / 5” — or an empty string for an empty gallery. */
export function galleryCounter(index: number, total: number): string {
  const n = Math.max(0, Math.floor(Number(total) || 0));
  if (!n) return '';
  const i = Math.max(0, Math.min(n - 1, Math.floor(Number(index) || 0)));
  return `${i + 1} / ${n}`;
}

/**
 * Should the fullscreen viewer open at all? One photo is enough — this is the
 * exact regression that made zoom look broken on single-image parts.
 */
export function canOpenViewer(total: number): boolean {
  return Math.max(0, Math.floor(Number(total) || 0)) >= 1;
}

/** Does this gallery get prev/next controls and swipe? */
export function isMultiImage(total: number): boolean {
  return Math.max(0, Math.floor(Number(total) || 0)) > 1;
}

/** Honest zoom caption for the viewer button. */
export function zoomStateLabel(scale: number): string {
  const s = clampZoom(scale);
  if (s <= MIN_ZOOM + 0.01) return '1× · pinch to zoom';
  return `${s.toFixed(1).replace(/\.0$/, '')}× · double-tap to reset`;
}
