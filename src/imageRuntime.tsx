// ── v1.3.1 SafeImage: the one component every photo goes through ────────────
// Responsibilities (all of them were missing, which is why photos stayed blank):
//   • normalize the URL first (see imageUrl.ts) instead of handing junk to RN
//   • bounded retry with backoff — and NO retry at all inside a list
//   • a real placeholder with an honest one-line reason, never a broken box
//   • cache bookkeeping (bounded LRU) so a fast scroll does not re-request
//   • `contain` fit + downsampled decode + fadeDuration 0 (no crop, no flicker)
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image, Text, View, type ImageStyle, type StyleProp } from 'react-native';
import { COLORS } from './constants';
import { F } from './components';
import {
  imageCache, imageReducer, initialImageState, prefetchPlan, retryDelayMs, scheduleRetry,
  type ImageMachineState, type RetryGate,
} from './imageCache';
import { imageRejectLabel, normalizeImageUrl } from './imageUrl';

/** One gate for the whole app so a dead host cannot retry from 20 rows. */
const gateRef: { current: RetryGate } = { current: { inflight: {}, retries: 0, dead: [] } };

export interface SafeImageState {
  /** URL to pass to <Image> ('' when nothing may be drawn). */
  uri: string;
  /** Draw the photo (possibly still loading). */
  visible: boolean;
  /** Show the placeholder (junk URL, or the photo failed for good). */
  showPlaceholder: boolean;
  placeholderText: string;
  needsCleartext: boolean;
  /** Key for <Image> — changes on retry so the request is actually re-made. */
  nonce: number;
  onLoad: () => void;
  onError: () => void;
}

/**
 * Hook form — used by the detail screen and the viewer so the retry budget and
 * the cache index are shared. `inList` disables retries for row thumbnails.
 */
export function useSafeImage(
  rawUrl: string | null | undefined,
  opts: { inList?: boolean; enabled?: boolean; width?: number; height?: number } = {},
): SafeImageState {
  const { inList = false, enabled = true } = opts;
  const norm = useMemo(() => normalizeImageUrl(rawUrl), [rawUrl]);
  const [state, setState] = useState<ImageMachineState>(() => initialImageState(norm.ok && enabled));
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // New photo (or a disabled slot) → start clean.
  useEffect(() => {
    setState(initialImageState(norm.ok && enabled));
    if (norm.ok && enabled) imageCache.touch(norm.url, undefined);
    return () => { if (timer.current) { clearTimeout(timer.current); timer.current = null; } };
  }, [norm.url, norm.ok, enabled]);

  const onLoad = useCallback(() => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    setState((s) => imageReducer(s, { type: 'load' }));
  }, []);

  const onError = useCallback(() => {
    setState((s) => {
      const next = imageReducer(s, { type: 'error', inList });
      if (next.status === 'loading' && next.attempt !== s.attempt) {
        const plan = scheduleRetry(gateRef.current, norm.url, s.attempt, inList);
        gateRef.current = plan.gate;
        if (plan.allowed) {
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            gateRef.current = { ...gateRef.current, inflight: {} };
            setState((cur) => imageReducer(cur, { type: 'retry' }));
          }, plan.delayMs);
        }
      }
      return next;
    });
  }, [inList, norm.url]);

  const placeholderText = norm.ok ? 'Photo did not load' : imageRejectLabel(norm.reject);
  return {
    uri: norm.ok ? norm.url : '',
    visible: norm.ok && (state.status === 'loading' || state.status === 'ready'),
    showPlaceholder: !norm.ok || state.status === 'missing',
    placeholderText,
    needsCleartext: norm.needsCleartext,
    nonce: state.nonce,
    onLoad,
    onError,
  };
}

export interface SafeImageProps {
  url: string | null | undefined;
  style?: StyleProp<ImageStyle>;
  /** Row/thumbnail: no retries, so a dead URL cannot storm a scroll. */
  inList?: boolean;
  /** Show a text line under/inside the placeholder box. */
  placeholder?: boolean;
  placeholderText?: string;
  resizeMode?: 'contain' | 'cover';
  accessibilityLabel?: string;
  /** Called with the normalised URL once known (viewer needs it). */
  onResolved?: (url: string) => void;
}

/**
 * The component. `contain` is the default on purpose: catalogue photos are
 * supplier photos of wildly different shapes and cropping them is dishonest.
 */
export function SafeImage({
  url, style, inList, placeholder = true, placeholderText, resizeMode = 'contain',
  accessibilityLabel, onResolved,
}: SafeImageProps) {
  const s = useSafeImage(url, { inList });
  useEffect(() => { if (s.uri && onResolved) onResolved(s.uri); }, [s.uri, onResolved]);

  if (s.visible) {
    return (
      <Image
        key={`${s.uri}#${s.nonce}`}
        source={{ uri: s.uri }}
        style={[{ backgroundColor: COLORS.white }, style]}
        resizeMode={resizeMode}
        resizeMethod="resize"
        fadeDuration={0}
        onLoad={s.onLoad}
        onError={s.onError}
        accessibilityLabel={accessibilityLabel}
      />
    );
  }
  return (
    <View
      style={[{
        backgroundColor: COLORS.white, alignItems: 'center', justifyContent: 'center',
        borderWidth: 1, borderColor: COLORS.borderSoft, padding: 6,
      }, style]}
      accessibilityLabel={accessibilityLabel ? `${accessibilityLabel} — no photo` : 'No photo'}
    >
      <Text style={{ fontSize: 18, color: COLORS.muted }}>🖼</Text>
      {placeholder ? (
        <Text numberOfLines={2} style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted, textAlign: 'center', marginTop: 2 }}>
          {placeholderText || s.placeholderText}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * Warm the gallery neighbours (bounded). Called by the detail screen; the
 * actual bytes land in the platform cache, we only record intent.
 */
export function warmGallery(urls: string[], index: number): string[] {
  const plan = prefetchPlan(urls, index);
  for (const u of plan) imageCache.touch(u, undefined);
  return plan;
}
