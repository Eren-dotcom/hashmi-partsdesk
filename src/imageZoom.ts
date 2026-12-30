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
