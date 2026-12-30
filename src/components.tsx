// ── HASHMI design system ───────────────────────────────────────────────────────
// Option C "Minimal Premium": white background, black type, lime #C8F542
// accent, calm greys, Inter everywhere, 16px radius, 1px dividers, list
// rows instead of heavy cards. Shared tokens only — no per-screen colours.
// Every text element shrinks/wraps safely at 360dp widths.

import { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TextInputProps,
  View,
  ViewStyle,
} from 'react-native';
import { COLORS } from './constants';
import { getThumbnailUri } from './thumb';
import { inr } from './format';
import { Item, stockLevel } from './types';
import { CategoryArt, EmptyArt, SuccessCheckArt, type ArtKind } from './art';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export const F = {
  black: 'Inter_800ExtraBold',
  xbold: 'Inter_800ExtraBold',
  bold: 'Inter_700Bold',
  body: 'Inter_400Regular',
  bodySemi: 'Inter_600SemiBold',
  bodyBold: 'Inter_700Bold',
  bodyBlack: 'Inter_900Black',
};

export function Skeleton({ width, height = 18, style }: { width?: number | string; height?: number; style?: ViewStyle }) {
  const [o, setO] = useState(0.45);
  useEffect(() => {
    const id = setInterval(() => setO((v) => (v > 0.8 ? 0.4 : 0.85)), 500);
    return () => clearInterval(id);
  }, []);
  return (
    <View
      style={[{
        width: width ?? '100%', height, backgroundColor: COLORS.surface, opacity: o,
        borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 16,
      }, style]}
    />
  );
}

export function HLogo({ size = 56, dark = false }: { size?: number; dark?: boolean }) {
  return (
    <View style={{
      width: size, height: size, borderRadius: Math.round(size * 0.28),
      backgroundColor: dark ? COLORS.black : COLORS.lime,
      borderWidth: 1, borderColor: dark ? COLORS.black : COLORS.borderSoft,
      alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    }}>
      <Text style={{
        fontFamily: F.black, fontSize: size * 0.5, lineHeight: size * 0.56,
        color: dark ? COLORS.lime : COLORS.black,
      }}>
        H
      </Text>
    </View>
  );
}

type StickerVariant = 'lime' | 'purple' | 'black' | 'white' | 'red';
const STICKER_BG: Record<StickerVariant, string> = {
  lime: COLORS.lime, purple: COLORS.purple, black: COLORS.black, white: COLORS.white, red: COLORS.red,
};

export function Sticker({ text, variant = 'lime', rotate = 0 }: { text: string; variant?: StickerVariant; rotate?: number }) {
  const fg = variant === 'lime' || variant === 'white' ? COLORS.black : COLORS.white;
  return (
    <View style={{
      backgroundColor: STICKER_BG[variant], borderWidth: 1, borderColor: variant === 'white' ? COLORS.borderSoft : COLORS.black,
      borderRadius: 999, paddingHorizontal: 9, paddingVertical: 4, transform: [{ rotate: `${rotate}deg` }],
      flexShrink: 1, maxWidth: '100%',
    }}>
      <Text numberOfLines={1} style={{ fontFamily: F.bodyBlack, fontSize: 10, color: fg, letterSpacing: 0.4 }}>{text}</Text>
    </View>
  );
}

export function stockSticker(item: Item): React.ReactNode {
  const lvl = stockLevel(item);
  if (item.qty <= 0) return <Sticker text="OUT OF STOCK" variant="red" />;
  if (lvl === 'CRITICAL') return <Sticker text="LOW STOCK!" variant="purple" />;
  if (lvl === 'LOW') return <Sticker text="LOW STOCK" variant="purple" />;
  return <Sticker text="IN STOCK" variant="lime" />;
}

// ── Button system (Minimal Premium shared tokens) ────────────────────────────
// One shared system for every CTA in the app: fixed-height pills/slabs with
// fitted single-line labels (360-412dp safe), icon+label alignment, pressed
// scale + Android ripple, muted non-interactive disabled, spinner loading,
// >=44dp touch targets, and full accessibility role/label/state wiring.
export const BUTTON_TOKENS = {
  height: 56, heightSmall: 48, radius: 16, scanRadius: 999, minTouch: 44, paddingHorizontal: 20,
} as const;
export const CHIP_TOKENS = { height: 44, heightSmall: 44, radius: 999 } as const;

/** Approved H-gear logo asset (exact file, never redrawn) — splash + headers. */
export const HASHMI_LOGO = require('../assets/hashmi-logo.png');

export type BtnVariant = 'lime' | 'black' | 'white' | 'purple' | 'outline' | 'scan';
export function NBButton({
  title, onPress, variant = 'lime', disabled, loading, style, textStyle, icon, small, accessibilityLabel,
}: {
  title: string;
  onPress: () => void;
  variant?: BtnVariant;
  disabled?: boolean;
  loading?: boolean;
  style?: ViewStyle;
  textStyle?: object;
  icon?: string;
  small?: boolean;
  accessibilityLabel?: string;
}) {
  const isScan = variant === 'scan';
  const bg = variant === 'lime' ? COLORS.lime
    : variant === 'black' || isScan ? COLORS.black
    : variant === 'purple' ? COLORS.purple
    : COLORS.white; // white + outline share the light surface
  const fg = variant === 'black' || variant === 'purple' || isScan ? COLORS.white : COLORS.black;
  const borderColor = variant === 'white' || variant === 'outline' ? COLORS.borderSoft : COLORS.black;
  const borderWidth = 1;
  const ripple = variant === 'black' || variant === 'purple' || isScan ? 'rgba(255,255,255,0.30)'
    : 'rgba(17,17,17,0.14)';
  const fontSize = small ? 14 : 15;
  const busy = !!disabled || !!loading;
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      android_ripple={{ color: ripple, borderless: false }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || title}
      accessibilityState={{ disabled: busy, busy: !!loading }}
      style={({ pressed }) => ({
        backgroundColor: variant === 'outline' && pressed && !busy ? COLORS.limeSoft : bg,
        borderWidth, borderColor,
        borderRadius: isScan ? BUTTON_TOKENS.scanRadius : BUTTON_TOKENS.radius,
        height: small ? BUTTON_TOKENS.heightSmall : BUTTON_TOKENS.height,
        paddingHorizontal: small ? 14 : BUTTON_TOKENS.paddingHorizontal,
        alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8,
        // v1.3.1: a long label ("Save backend keys") used to widen the pill past
        // the 360dp edge on a Settings row; minWidth 0 + shrink keeps it inside.
        minWidth: 0, flexShrink: 1, maxWidth: '100%',
        opacity: busy ? 0.45 : pressed ? 0.94 : 1,
        transform: [{ scale: pressed && !busy ? 0.97 : 1 }],
        shadowColor: COLORS.black, shadowOffset: { width: 0, height: 1 },
        shadowOpacity: 0.05, shadowRadius: 4, elevation: 1,
        ...style,
      })}
    >
      {loading ? (
        <ActivityIndicator color={fg} size="small" />
      ) : icon ? (
        <Text style={{ fontFamily: F.bodyBlack, fontSize: small ? 15 : 17, color: fg, flexShrink: 0 }}>{icon}</Text>
      ) : null}
      <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.72}
        style={[{ fontFamily: F.xbold, fontSize, lineHeight: fontSize + 5, color: fg, letterSpacing: 0.2, flexShrink: 1, textAlign: 'center' }, textStyle]}>{title}</Text>
    </Pressable>
  );
}

export function NBCard({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  return (
    <View style={[{
      backgroundColor: COLORS.white, borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 16,
      shadowColor: COLORS.black, shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.04, shadowRadius: 4, elevation: 1,
      padding: 16,
    }, style]}>
      {children}
    </View>
  );
}

export function ScreenHeader({
  title, subtitle, onBack, right, badge,
}: {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  right?: React.ReactNode;
  badge?: React.ReactNode;
}) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 6 }}>
      {onBack ? (
        <Pressable
          onPress={onBack}
          android_ripple={{ color: 'rgba(10,10,10,0.12)' }}
          accessibilityRole="button" accessibilityLabel="Go back"
          style={{
            width: 44, height: 44, borderRadius: 16, borderWidth: 1, borderColor: COLORS.borderSoft,
            backgroundColor: COLORS.white, alignItems: 'center', justifyContent: 'center', flexShrink: 0,
          }}
        >
          <Text style={{ fontFamily: F.black, fontSize: 18, color: COLORS.black }}>←</Text>
        </Pressable>
      ) : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <Text style={{ fontFamily: F.black, fontSize: 23, color: COLORS.black, flexShrink: 1, minWidth: 0 }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.72}>{title}</Text>
          {badge ? <View style={{ flexShrink: 0, maxWidth: '46%' }}>{badge}</View> : null}
        </View>
        {subtitle ? <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted, flexShrink: 1 }} numberOfLines={2}>{subtitle}</Text> : null}
      </View>
      {right}
    </View>
  );
}

interface NBInputProps extends TextInputProps {
  label?: string;
  hint?: string;
  boxStyle?: ViewStyle;
}

export function NBInput({ label, hint, style, boxStyle, ...rest }: NBInputProps) {
  return (
    <View style={[{ gap: 4 }, boxStyle]}>
      {label ? (
        <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.muted, letterSpacing: 0.4 }}>
          {label.toUpperCase()}
        </Text>
      ) : null}
      <TextInput
        placeholderTextColor={COLORS.muted}
        style={[{
          borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 16, backgroundColor: COLORS.white,
          paddingHorizontal: 14, paddingVertical: 11, minHeight: 50,
          fontFamily: F.bodyBold, fontSize: 15, color: COLORS.black,
        }, style]}
        {...rest}
      />
      {hint ? <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{hint}</Text> : null}
    </View>
  );
}

export function Chip({
  label, selected, onPress, small,
}: {
  label: string; selected?: boolean; onPress?: () => void; small?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      hitSlop={small ? { top: 3, bottom: 3, left: 2, right: 2 } : undefined}
      android_ripple={{ color: selected ? 'rgba(17,17,17,0.18)' : 'rgba(17,17,17,0.10)', borderless: false }}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!selected, disabled: !onPress }}
      style={({ pressed }) => ({
        backgroundColor: selected ? COLORS.lime : COLORS.white,
        borderWidth: 1, borderColor: selected ? COLORS.lime : COLORS.borderSoft, borderRadius: CHIP_TOKENS.radius,
        paddingHorizontal: small ? 11 : 14,
        minHeight: small ? CHIP_TOKENS.heightSmall : CHIP_TOKENS.height, justifyContent: 'center', maxWidth: '100%',
        opacity: pressed ? 0.88 : 1,
        transform: [{ scale: pressed ? 0.97 : 1 }],
      })}
    >
      <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={{
        fontFamily: F.bodyBlack, fontSize: small ? 11 : 12, lineHeight: small ? 15 : 17, flexShrink: 1,
        color: COLORS.black,
      }}>
        {selected ? '✓ ' : ''}{label}
      </Text>
    </Pressable>
  );
}

export function Segmented<T extends string>({
  options, value, onChange, selectedColor,
}: {
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (v: T) => void;
  selectedColor?: string;
}) {
  return (
    <View style={{
      flexDirection: 'row', borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 16,
      backgroundColor: COLORS.surface, overflow: 'hidden',
    }}>
      {options.map((o, i) => {
        const sel = o.value === value;
        return (
          <Pressable
            key={o.value}
            onPress={() => onChange(o.value)}
            android_ripple={{ color: 'rgba(10,10,10,0.14)', borderless: false }}
            accessibilityRole="button"
            accessibilityLabel={o.label}
            accessibilityState={{ selected: sel }}
            style={({ pressed }) => ({
              flex: 1, paddingVertical: 11, alignItems: 'center', justifyContent: 'center',
              backgroundColor: sel ? (selectedColor || COLORS.lime) : COLORS.white,
              borderLeftWidth: i > 0 ? 1 : 0, borderLeftColor: COLORS.borderSoft,
              minHeight: 48, opacity: pressed ? 0.85 : 1,
            })}
          >
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black, flexShrink: 1 }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function QtyStepper({
  value, onChange, min = 0, max, big,
}: {
  value: number; onChange: (n: number) => void; min?: number; max?: number; big?: boolean;
}) {
  const set = (n: number) => {
    const v = Math.max(min, max !== undefined ? Math.min(max, n) : n);
    onChange(v);
  };
  const btn = big ? 50 : 44;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Pressable
        onPress={() => set(value - 1)}
        android_ripple={{ color: 'rgba(10,10,10,0.14)' }}
        accessibilityRole="button" accessibilityLabel="Decrease quantity"
        style={{
          width: btn, height: btn, borderRadius: 16, borderWidth: 1, borderColor: COLORS.borderSoft,
          backgroundColor: COLORS.white, alignItems: 'center', justifyContent: 'center',
        }}
      >
        <Text style={{ fontFamily: F.black, fontSize: 20, color: COLORS.black }}>−</Text>
      </Pressable>
      <View style={{
        minWidth: big ? 58 : 46, alignItems: 'center', borderWidth: 1, borderColor: COLORS.borderSoft,
        borderRadius: 16, backgroundColor: COLORS.limeSoft, paddingVertical: big ? 10 : 6,
      }}>
        <Text style={{ fontFamily: F.black, fontSize: big ? 20 : 16, color: COLORS.black }}>{value}</Text>
      </View>
      <Pressable
        onPress={() => set(value + 1)}
        android_ripple={{ color: 'rgba(10,10,10,0.14)' }}
        accessibilityRole="button" accessibilityLabel="Increase quantity"
        style={{
          width: btn, height: btn, borderRadius: 16, borderWidth: 1, borderColor: COLORS.borderSoft,
          backgroundColor: COLORS.lime, alignItems: 'center', justifyContent: 'center',
        }}
      >
        <Text style={{ fontFamily: F.black, fontSize: 20, color: COLORS.black }}>+</Text>
      </Pressable>
    </View>
  );
}

export function EmptyState({
  title, message, actionLabel, onAction, stickerText, art,
}: {
  title: string; message?: string; actionLabel?: string; onAction?: () => void; stickerText?: string; art?: ArtKind;
}) {
  return (
    <View style={{ alignItems: 'center', paddingVertical: 30, paddingHorizontal: 24, gap: 10 }}>
      {art ? <EmptyArt kind={art} size={150} /> : null}
      {stickerText ? <Sticker text={stickerText} variant="purple" /> : null}
      <Text style={{ fontFamily: F.black, fontSize: 20, color: COLORS.black, textAlign: 'center' }}>{title}</Text>
      {message ? (
        <Text style={{ fontFamily: F.body, fontSize: 13, color: COLORS.muted, textAlign: 'center' }}>{message}</Text>
      ) : null}
      {actionLabel && onAction ? <NBButton title={actionLabel} onPress={onAction} style={{ marginTop: 6 }} /> : null}
    </View>
  );
}

export function StatTile({
  label, value, sub, bg, fg, onPress, sticker,
}: {
  label: string; value: string; sub?: string; bg: string; fg: string;
  onPress?: () => void; sticker?: string;
}) {
  void bg; void fg; // Minimal Premium: every stat tile shares the white surface.
  return (
    <Pressable
      onPress={onPress}
      style={{
        flex: 1, minWidth: 0, backgroundColor: COLORS.white, borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 16,
        padding: 14, minHeight: 104,
      }}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.8, flexShrink: 1 }}>{label.toUpperCase()}</Text>
        {sticker ? <Sticker text={sticker} variant="lime" /> : null}
      </View>
      <Text style={{ fontFamily: F.black, fontSize: 25, color: COLORS.black, marginTop: 2 }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.58}>{value}</Text>
      {sub ? <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={2}>{sub}</Text> : null}
    </Pressable>
  );
}

export type SyncBadgeState = 'synced' | 'syncing' | 'offline' | 'error' | 'not-configured' | 'auth-required' | 'pending';

export function SyncBadge({
  state, pending, onPress,
}: {
  state: SyncBadgeState; pending: number; onPress?: () => void;
}) {
  let label = 'LOCAL';
  let variant: StickerVariant = 'white';
  if (state === 'synced') { label = '✓ SYNCED'; variant = 'lime'; }
  else if (state === 'syncing') { label = 'SYNCING…'; variant = 'purple'; }
  else if (state === 'offline') { label = 'OFFLINE'; variant = 'black'; }
  else if (state === 'error') { label = 'SYNC ERROR'; variant = 'red'; }
  else if (state === 'not-configured') { label = 'LOCAL ONLY'; variant = 'white'; }
  else if (state === 'auth-required') { label = 'SIGN-IN TO SYNC'; variant = 'purple'; }
  if (pending > 0 && (state === 'synced' || state === 'not-configured' || state === 'auth-required')) {
    label = `${label} · ${pending} PENDING`;
  } else if (pending > 0 && state !== 'syncing') {
    label = `${label} · ${pending}`;
  }
  const inner = <Sticker text={label} variant={variant} />;
  if (!onPress) return inner;
  return <Pressable onPress={onPress} style={{ padding: 2 }}>{inner}</Pressable>;
}

export function ItemPhoto({ item, size = 84 }: { item: Item; size?: number }) {
  const srcUri = item.photoUri || '';
  const isLocal = srcUri.startsWith('file://');
  const [thumbUri, setThumbUri] = useState<string | null>(null);
  const [thumbFailed, setThumbFailed] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    setImgFailed(false);
    setThumbFailed(false);
    if (!isLocal) { setThumbUri(null); return; }
    setThumbUri(null);
    void getThumbnailUri(srcUri, Math.round(size * 2)).then((t) => {
      if (!alive) return;
      if (t) setThumbUri(t); else setThumbFailed(true);
    }).catch(() => { if (alive) setThumbFailed(true); });
    return () => { alive = false; };
  }, [srcUri, isLocal, size]);
  // Local photos show ONLY the resized thumbnail (never decode the full-size
  // camera image into list rows); if thumbnailing failed we fall back to the
  // original. While pending, the placeholder art below shows — never blank.
  const shown = !srcUri ? null : isLocal ? (thumbUri || (thumbFailed ? srcUri : null)) : srcUri;
  if (shown && !imgFailed) {
    // Placeholder art sits UNDER the image: the box is never blank while the
    // (cached, resized) thumbnail loads, and a broken file falls back to art.
    return (
      <View style={{ width: size, height: size, borderRadius: 16, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.borderSoft, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
        <CategoryArt category={item.category} size={size * 0.62} />
        <Image
          source={{ uri: shown }}
          style={{ position: 'absolute', width: size, height: size, borderRadius: 16 }}
          resizeMode="cover"
          onError={() => setImgFailed(true)}
        />
      </View>
    );
  }
  return (
    <View style={{
      width: size, height: size, borderRadius: 16,
      backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.borderSoft,
      alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
    }}>
      <CategoryArt category={item.category} size={size * 0.62} />
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 8, color: COLORS.black, letterSpacing: 0.5, marginTop: 1 }}>
        {(item.category || 'PART').toUpperCase().slice(0, 12)}
      </Text>
    </View>
  );
}

export function SuccessCheckPop({ popKey, size = 112 }: { popKey: number; size?: number }) {
  const scale = useRef(new Animated.Value(0.3)).current;
  const opacity = useRef(new Animated.Value(0)).current;
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!popKey) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      const reduce = await AccessibilityInfo.isReduceMotionEnabled().catch(() => false);
      if (!alive) return;
      setShow(true);
      scale.setValue(reduce ? 1 : 0.3);
      opacity.setValue(0);
      Animated.parallel([
        Animated.spring(scale, { toValue: 1, friction: 5, tension: 150, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: 180, useNativeDriver: true }),
      ]).start();
      timer = setTimeout(() => {
        Animated.timing(opacity, { toValue: 0, duration: 260, useNativeDriver: true }).start(() => {
          if (alive) setShow(false);
        });
      }, 1350);
    })();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [popKey, scale, opacity]);
  if (!show) return null;
  return (
    <View pointerEvents="none" style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', zIndex: 60 }}>
      <Animated.View style={{ opacity, transform: [{ scale }] }}>
        <SuccessCheckArt size={size} />
      </Animated.View>
    </View>
  );
}

export function PriceText({ value, strike, size = 16, color = COLORS.black }: { value: number; strike?: number; size?: number; color?: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' }}>
      <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} style={{ fontFamily: F.black, fontSize: size, color, flexShrink: 1 }}>{inr(value)}</Text>
      {strike !== undefined && strike > value ? (
        <Text style={{ fontFamily: F.bodyBold, fontSize: size - 3, color: COLORS.muted, textDecorationLine: 'line-through' }}>
          {inr(strike)}
        </Text>
      ) : null}
    </View>
  );
}

export function ModalSheet({
  visible, onClose, title, children,
}: {
  visible: boolean; onClose: () => void; title: string; children: React.ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable
          onPress={(e) => e.stopPropagation()}
          style={{
            backgroundColor: COLORS.white, borderTopWidth: 1, borderColor: COLORS.borderSoft,
            borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 16,
            paddingBottom: Math.max(16, insets.bottom), maxHeight: '92%',
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10, gap: 10 }}>
            <Text style={{ fontFamily: F.black, fontSize: 19, color: COLORS.black, flex: 1, flexShrink: 1, minWidth: 0 }} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.8}>{title}</Text>
            <Pressable
              onPress={onClose}
              android_ripple={{ color: 'rgba(10,10,10,0.12)' }}
              accessibilityRole="button" accessibilityLabel="Close"
              style={{
                width: 44, height: 44, borderRadius: 16, borderWidth: 1, borderColor: COLORS.borderSoft,
                backgroundColor: COLORS.white, alignItems: 'center', justifyContent: 'center', flexShrink: 0,
              }}
            >
              <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>✕</Text>
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} style={{ flexShrink: 1 }}>
            {children}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

export function AvatarTile({ name, size = 46, color = COLORS.lime }: { name: string; size?: number; color?: string }) {
  const letters = (name || '?').trim().split(/\s+/).filter(Boolean);
  const txt = ((letters[0]?.[0] || '?') + (letters[1]?.[0] || '')).toUpperCase();
  return (
    <View style={{
      width: size, height: size, borderRadius: size / 2, borderWidth: 1, borderColor: COLORS.borderSoft,
      backgroundColor: color, alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    }}>
      <Text style={{ fontFamily: F.black, fontSize: size * 0.36, color: COLORS.black }}>{txt}</Text>
    </View>
  );
}

export function DetailRow({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 6 }}>
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.5 }}>{label.toUpperCase()}</Text>
      <Text style={{
        fontFamily: bold ? F.black : F.bodyBold, fontSize: 13, color: COLORS.black, flex: 1, textAlign: 'right',
      }}>
        {value}
      </Text>
    </View>
  );
}

export function ledgerReasonLabel(reason: string): string {
  const map: Record<string, string> = {
    OPENING: 'Opening stock',
    STOCK_IN: 'Stock IN',
    STOCK_OUT: 'Stock OUT',
    SALE: 'Sold',
    SALE_RETURN: 'Sale return',
    RETURN_IN: 'Return in',
    PO_RECEIVE: 'PO received',
    SUPPLIER_INVOICE_IN: 'Supplier invoice in',
    TRANSFER_IN: 'Transfer in',
    TRANSFER_OUT: 'Transfer out',
    ADJUST: 'Adjusted',
  };
  return map[reason] || reason;
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1, backgroundColor: 'rgba(10,10,10,0.55)', justifyContent: 'flex-end',
  },
});
