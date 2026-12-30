// ── v1.3.1 PhotoViewer: one viewer for one photo OR many ────────────────────
// What was wrong on the phone:
//   • the fullscreen viewer only existed inside the multi-image branch, so a
//     part with a single photo could not be zoomed at all (the “zoom does not
//     work” report);
//   • zoom was “tap to step”, with no pinch, no pan and no double-tap;
//   • a photo that failed to load left an empty black screen with no way out.
//
// This screen fixes all three. Gestures use React Native's own PanResponder, so
// there is no new native dependency (and no APK growth):
//   • pinch (two fingers)      → scale 1×…4×, clamped
//   • drag while zoomed        → pan, clamped to the photo edges
//   • double-tap               → 1× ⇄ 2.5×
//   • swipe at 1×              → previous / next photo (multi-image only)
//   • tap the ✕ / Android back → close (available in every state)
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Image, Modal, PanResponder, Pressable, Text, View, useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLORS } from '../constants';
import { F } from '../components';
import {
  DOUBLE_TAP_MS, MAX_ZOOM, MIN_ZOOM, TAP_SLOP, canOpenViewer, clampPan, clampZoom, decideGesture,
  doubleTapZoom, galleryCounter, isMultiImage, panBounds, pinchScale, stepIndex, touchDistance,
  zoomStateLabel,
} from '../imageZoom';
import { normalizeImageUrl } from '../imageUrl';
import { SafeImage } from '../imageRuntime';

export interface PhotoViewerProps {
  visible: boolean;
  urls: string[];
  index: number;
  onClose: () => void;
  onIndexChange?: (index: number) => void;
  title?: string;
}

export function PhotoViewer({ visible, urls, index, onClose, onIndexChange, title }: PhotoViewerProps) {
  const insets = useSafeAreaInsets();
  const win = useWindowDimensions();
  const list = useMemo(() => (Array.isArray(urls) ? urls.filter((u) => typeof u === 'string' && u) : []), [urls]);
  const total = list.length;
  const safeIndex = Math.max(0, Math.min(Math.max(0, total - 1), Math.floor(Number(index) || 0)));
  const current = list[safeIndex] || '';

  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  // Live mirrors: PanResponder's callbacks are created once and would otherwise
  // close over the scale/pan of the first render (a real bug on a phone: the
  // second pinch started from 1× again).
  const scaleRef = useRef(1);
  const panRef = useRef({ x: 0, y: 0 });
  scaleRef.current = scale;
  panRef.current = pan;

  // Gesture bookkeeping lives in a ref: PanResponder callbacks are created once
  // and would otherwise close over stale scale/pan values.
  const g = useRef({
    startScale: 1, startDist: 0, startPan: { x: 0, y: 0 },
    dx: 0, dy: 0, lastTapAt: 0, pinching: false,
  });

  const reset = useCallback(() => {
    setScale(1);
    setPan({ x: 0, y: 0 });
    g.current.startScale = 1;
    g.current.startPan = { x: 0, y: 0 };
  }, []);

  // New photo or closed viewer → back to fit.
  useEffect(() => { reset(); }, [safeIndex, visible, reset]);

  const go = useCallback((dir: -1 | 1) => {
    const next = stepIndex(safeIndex, total, dir);
    if (next === safeIndex) return;
    if (onIndexChange) onIndexChange(next);
  }, [onIndexChange, safeIndex, total]);

  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => {
        const touches = e.nativeEvent.touches || [];
        g.current.startDist = touchDistance(touches);
        g.current.startScale = scaleRef.current;
        g.current.startPan = panRef.current;
        g.current.dx = 0;
        g.current.dy = 0;
        g.current.pinching = touches.length >= 2;
      },
      onPanResponderMove: (e, gesture) => {
        const touches = e.nativeEvent.touches || [];
        g.current.dx = gesture.dx;
        g.current.dy = gesture.dy;
        if (touches.length >= 2) {
          const d = touchDistance(touches);
          if (!g.current.pinching) {
            g.current.pinching = true;
            g.current.startDist = d;
            g.current.startScale = scaleRef.current;
          }
          setScale(pinchScale(g.current.startScale, g.current.startDist, d));
          return;
        }
        if (scaleRef.current > MIN_ZOOM + 0.01) {
          const next = clampPan(
            { x: g.current.startPan.x + gesture.dx, y: g.current.startPan.y + gesture.dy },
            scaleRef.current, win.width, win.height,
          );
          setPan(next);
        }
      },
      onPanResponderRelease: (_e, gesture) => {
        const wasPinch = g.current.pinching;
        const outcome = decideGesture({
          dx: gesture.dx,
          dy: gesture.dy,
          scale: scaleRef.current,
          viewW: win.width,
          sinceLastTapMs: g.current.lastTapAt ? Date.now() - g.current.lastTapAt : null,
        });
        if (wasPinch) {
          g.current.pinching = false;
          // Settle inside the legal range; a pinch below 1× snaps back to fit.
          setScale((s) => {
            const c = clampZoom(s);
            if (c <= MIN_ZOOM + 0.01) setPan({ x: 0, y: 0 });
            return c;
          });
          return;
        }
        if (outcome === 'double-tap') {
          g.current.lastTapAt = 0;
          setScale((s) => {
            const z = doubleTapZoom(s);
            if (z <= MIN_ZOOM + 0.01) setPan({ x: 0, y: 0 });
            return z;
          });
          return;
        }
        if (outcome === 'tap') {
          g.current.lastTapAt = Date.now();
          return;
        }
        if (outcome === 'swipe-next') { go(1); return; }
        if (outcome === 'swipe-prev') { go(-1); return; }
        if (outcome === 'pan') {
          // Keep the offset legal after the drag ends.
          setPan((p) => clampPan(p, scaleRef.current, win.width, win.height));
        }
      },
      onPanResponderTerminate: () => { g.current.pinching = false; },
    }),
  ).current;

  if (!visible || !canOpenViewer(total)) return null;

  const norm = normalizeImageUrl(current);
  const bounds = panBounds(scale, win.width, win.height);
  const multi = isMultiImage(total);

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: '#000' }}>
        {/* photo area — gestures live on this surface */}
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }} {...responder.panHandlers}>
          {norm.ok ? (
            <Image
              key={norm.url}
              source={{ uri: norm.url }}
              style={{
                width: win.width,
                height: Math.max(120, win.height - 180),
                transform: [{ translateX: pan.x }, { translateY: pan.y }, { scale }],
                backgroundColor: '#000',
              }}
              resizeMode="contain"
              resizeMethod="resize"
              fadeDuration={0}
            />
          ) : (
            <View style={{ alignItems: 'center', gap: 8, paddingHorizontal: 32 }}>
              <Text style={{ fontSize: 34 }}>🖼</Text>
              <Text style={{ fontFamily: F.body, fontSize: 13, color: '#CFCFCF', textAlign: 'center' }}>
                No photo for this part
              </Text>
            </View>
          )}
        </View>

        {/* top bar: close + title + counter (safe-area aware on every device) */}
        <View
          style={{
            position: 'absolute', left: 0, right: 0, top: 0,
            paddingTop: insets.top + 8, paddingHorizontal: 12, paddingBottom: 8,
            flexDirection: 'row', alignItems: 'center', gap: 8,
          }}
        >
          <View style={{ flex: 1, minWidth: 0 }}>
            {title ? (
              <Text numberOfLines={1} style={{ fontFamily: F.bodyBlack, fontSize: 12, color: '#fff' }}>{title}</Text>
            ) : null}
            <Text numberOfLines={1} style={{ fontFamily: F.body, fontSize: 11, color: '#B9B9B9' }}>
              {galleryCounter(safeIndex, total)}
            </Text>
          </View>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Close photo"
            hitSlop={10}
            style={{
              minWidth: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center',
              backgroundColor: 'rgba(255,255,255,0.16)', paddingHorizontal: 10,
            }}
          >
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 17, color: '#fff' }}>✕</Text>
          </Pressable>
        </View>

        {/* bottom bar: zoom state, reset, prev/next — buttons work without gestures */}
        <View
          style={{
            position: 'absolute', left: 0, right: 0, bottom: 0,
            paddingBottom: insets.bottom + 12, paddingTop: 8, paddingHorizontal: 12,
            flexDirection: 'row', alignItems: 'center', gap: 8,
          }}
        >
          {multi ? (
            <Pressable
              onPress={() => go(-1)}
              disabled={safeIndex <= 0}
              accessibilityRole="button"
              accessibilityLabel="Previous photo"
              style={{
                minWidth: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center',
                backgroundColor: 'rgba(255,255,255,0.16)', opacity: safeIndex <= 0 ? 0.35 : 1, paddingHorizontal: 12,
              }}
            >
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 16, color: '#fff' }}>‹</Text>
            </Pressable>
          ) : null}

          <Pressable
            onPress={() => {
              const z = doubleTapZoom(scaleRef.current);
              setScale(z);
              if (z <= MIN_ZOOM + 0.01) setPan({ x: 0, y: 0 });
            }}
            accessibilityRole="button"
            accessibilityLabel="Toggle zoom"
            style={{
              flex: 1, minWidth: 0, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center',
              backgroundColor: 'rgba(255,255,255,0.16)', paddingHorizontal: 12,
            }}
          >
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}
              style={{ fontFamily: F.bodyBlack, fontSize: 12, color: '#fff' }}>
              {zoomStateLabel(scale)}
            </Text>
          </Pressable>

          {multi ? (
            <Pressable
              onPress={() => go(1)}
              disabled={safeIndex >= total - 1}
              accessibilityRole="button"
              accessibilityLabel="Next photo"
              style={{
                minWidth: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center',
                backgroundColor: 'rgba(255,255,255,0.16)', opacity: safeIndex >= total - 1 ? 0.35 : 1, paddingHorizontal: 12,
              }}
            >
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 16, color: '#fff' }}>›</Text>
            </Pressable>
          ) : null}
        </View>

        {/* a zoomed photo must never be lost off-screen: one tap resets */}
        {scale > MIN_ZOOM + 0.01 || bounds.maxX > 0 ? (
          <Pressable
            onPress={reset}
            accessibilityRole="button"
            accessibilityLabel="Reset zoom"
            style={{
              position: 'absolute', right: 12, bottom: insets.bottom + 64,
              backgroundColor: 'rgba(255,255,255,0.16)', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7,
            }}
          >
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: '#fff' }}>Reset</Text>
          </Pressable>
        ) : null}
      </View>
    </Modal>
  );
}

/** Thumbnail strip used under the hero (n taps → that photo in the viewer). */
export function PhotoThumbs({
  urls, index, onPick, size = 62,
}: { urls: string[]; index: number; onPick: (i: number) => void; size?: number }) {
  if (!urls.length) return null;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      {urls.map((u, i) => (
        <Pressable
          key={`${u}-${i}`}
          onPress={() => onPick(i)}
          accessibilityRole="button"
          accessibilityLabel={`Photo ${i + 1} of ${urls.length}`}
          style={{
            width: size, height: size, borderRadius: 10, overflow: 'hidden',
            borderWidth: i === index ? 2 : 1, borderColor: i === index ? COLORS.black : COLORS.borderSoft,
          }}
        >
          <SafeImage url={u} inList style={{ width: '100%', height: '100%' }} placeholder={false} resizeMode="contain" />
        </Pressable>
      ))}
    </View>
  );
}
