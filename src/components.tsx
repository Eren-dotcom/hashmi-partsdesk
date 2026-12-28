// ── HASHMI design system ───────────────────────────────────────────────────────
// GEN-Z neo-brutalism per reference boards: lime #C8FF00 / black #0A0A0A /
// white / electric purple #7B2FFF on off-white #F2F2ED. Thick black borders,
// hard offset shadows, rotated sticker badges, chunky type, big tap targets.

import React, { useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Image,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TextInputProps,
  View,
  ViewStyle,
} from 'react-native';
import { COLORS } from './constants';
import { inr } from './format';
import { Item, stockLevel } from './types';
import { dateFmt } from './format';
import { CategoryArt, EmptyArt, Halftone, SuccessCheckArt, type ArtKind } from './art';

export const F = {
  black: 'Poppins_900Black',
  xbold: 'Poppins_800ExtraBold',
  bold: 'Poppins_700Bold',
  body: 'Inter_400Regular',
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
        width: width ?? '100%', height, backgroundColor: COLORS.white, opacity: o,
        borderWidth: 3, borderColor: COLORS.black, borderRadius: 12,
        shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
      }, style]}
    />
  );
}

export function HLogo({ size = 56, dark = false }: { size?: number; dark?: boolean }) {
  return (
    <View style={{ width: size, height: size }}>
      <View
        style={{
          position: 'absolute', left: size * 0.09, top: size * 0.09,
          width: size * 0.88, height: size * 0.88, backgroundColor: COLORS.purple,
          borderWidth: Math.max(2, size * 0.045), borderColor: COLORS.black, borderRadius: size * 0.18,
        }}
      />
      <View
        style={{
          position: 'absolute', left: 0, top: 0,
          width: size * 0.88, height: size * 0.88,
          backgroundColor: dark ? COLORS.black : COLORS.lime,
          borderWidth: Math.max(2, size * 0.045), borderColor: dark ? COLORS.lime : COLORS.black,
          borderRadius: size * 0.18,
          alignItems: 'center', justifyContent: 'center',
        }}
      >
        <Text style={{
          fontFamily: F.black, fontSize: size * 0.52, lineHeight: size * 0.58,
          color: dark ? COLORS.lime : COLORS.black,
        }}>
          H
        </Text>
      </View>
    </View>
  );
}

type StickerVariant = 'lime' | 'purple' | 'black' | 'white' | 'red';
const STICKER_BG: Record<StickerVariant, string> = {
  lime: COLORS.lime, purple: COLORS.purple, black: COLORS.black, white: COLORS.white, red: COLORS.red,
};

export function Sticker({ text, variant = 'lime', rotate = -2 }: { text: string; variant?: StickerVariant; rotate?: number }) {
  const fg = variant === 'lime' || variant === 'white' ? COLORS.black : COLORS.white;
  return (
    <View style={{
      backgroundColor: STICKER_BG[variant], borderWidth: 2, borderColor: COLORS.black,
      paddingHorizontal: 8, paddingVertical: 3, transform: [{ rotate: `${rotate}deg` }],
      shadowColor: COLORS.black, shadowOffset: { width: 2, height: 2 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
    }}>
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: fg, letterSpacing: 0.4 }}>{text}</Text>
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

type BtnVariant = 'lime' | 'black' | 'white' | 'purple';
export function NBButton({
  title, onPress, variant = 'lime', disabled, loading, style, textStyle, icon,
}: {
  title: string;
  onPress: () => void;
  variant?: BtnVariant;
  disabled?: boolean;
  loading?: boolean;
  style?: ViewStyle;
  textStyle?: object;
  icon?: string;
}) {
  const bg = variant === 'lime' ? COLORS.lime : variant === 'black' ? COLORS.black : variant === 'purple' ? COLORS.purple : COLORS.white;
  const fg = variant === 'black' || variant === 'purple' ? COLORS.white : COLORS.black;
  if (variant === 'lime') { /* lime primary */ }
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => ({
        backgroundColor: bg,
        borderWidth: 3, borderColor: COLORS.black, borderRadius: 14,
        paddingVertical: 13, paddingHorizontal: 16, minHeight: 50,
        alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8,
        opacity: disabled ? 0.45 : 1,
        transform: [{ translateX: pressed ? 2 : 0 }, { translateY: pressed ? 2 : 0 }],
        shadowColor: COLORS.black, shadowOffset: { width: pressed ? 1 : 4, height: pressed ? 1 : 4 },
        shadowOpacity: 1, shadowRadius: 0, elevation: 3,
        ...style,
      })}
    >
      {loading ? (
        <ActivityIndicator color={fg} size="small" />
      ) : icon ? (
        <Text style={{ fontFamily: F.bodyBlack, fontSize: 16, color: fg }}>{icon}</Text>
      ) : null}
      <Text style={[{ fontFamily: F.xbold, fontSize: 15, color: fg, letterSpacing: 0.3 }, textStyle]}>{title}</Text>
    </Pressable>
  );
}

export function NBCard({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  return (
    <View style={[{
      backgroundColor: COLORS.white, borderWidth: 3, borderColor: COLORS.black, borderRadius: 16,
      shadowColor: COLORS.black, shadowOffset: { width: 4, height: 4 }, shadowOpacity: 1, shadowRadius: 0, elevation: 3,
      padding: 14,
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
          style={{
            width: 44, height: 44, borderRadius: 12, borderWidth: 3, borderColor: COLORS.black,
            backgroundColor: COLORS.white, alignItems: 'center', justifyContent: 'center',
            shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
          }}
        >
          <Text style={{ fontFamily: F.black, fontSize: 18, color: COLORS.black }}>←</Text>
        </Pressable>
      ) : null}
      <View style={{ flex: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={{ fontFamily: F.black, fontSize: 24, color: COLORS.black }} numberOfLines={1}>{title}</Text>
          {badge}
        </View>
        {subtitle ? <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted }}>{subtitle}</Text> : null}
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
        <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black, letterSpacing: 0.6 }}>
          {label.toUpperCase()}
        </Text>
      ) : null}
      <TextInput
        placeholderTextColor="#9A9A92"
        style={[{
          borderWidth: 3, borderColor: COLORS.black, borderRadius: 12, backgroundColor: COLORS.white,
          paddingHorizontal: 12, paddingVertical: 10, minHeight: 50,
          fontFamily: F.bodyBold, fontSize: 15, color: COLORS.black,
          shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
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
      style={{
        backgroundColor: selected ? COLORS.black : COLORS.white,
        borderWidth: 2.5, borderColor: COLORS.black, borderRadius: 999,
        paddingHorizontal: small ? 10 : 14, paddingVertical: small ? 6 : 8,
        shadowColor: COLORS.black, shadowOffset: { width: 2, height: 2 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
        transform: [{ translateY: selected ? 1 : 0 }],
      }}
    >
      <Text style={{
        fontFamily: F.bodyBlack, fontSize: small ? 11 : 12,
        color: selected ? COLORS.lime : COLORS.black,
      }}>
        {label}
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
      flexDirection: 'row', borderWidth: 3, borderColor: COLORS.black, borderRadius: 14,
      backgroundColor: COLORS.white, overflow: 'hidden',
      shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
    }}>
      {options.map((o, i) => {
        const sel = o.value === value;
        return (
          <Pressable
            key={o.value}
            onPress={() => onChange(o.value)}
            style={{
              flex: 1, paddingVertical: 11, alignItems: 'center', justifyContent: 'center',
              backgroundColor: sel ? (selectedColor || COLORS.lime) : COLORS.white,
              borderLeftWidth: i > 0 ? 2.5 : 0, borderLeftColor: COLORS.black,
              minHeight: 46,
            }}
          >
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>{o.label}</Text>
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
  const btn = big ? 50 : 40;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Pressable
        onPress={() => set(value - 1)}
        style={{
          width: btn, height: btn, borderRadius: 12, borderWidth: 3, borderColor: COLORS.black,
          backgroundColor: COLORS.white, alignItems: 'center', justifyContent: 'center',
          shadowColor: COLORS.black, shadowOffset: { width: 2, height: 2 }, shadowOpacity: 1, shadowRadius: 0,
        }}
      >
        <Text style={{ fontFamily: F.black, fontSize: 20, color: COLORS.black }}>−</Text>
      </Pressable>
      <View style={{
        minWidth: big ? 58 : 46, alignItems: 'center', borderWidth: 3, borderColor: COLORS.black,
        borderRadius: 12, backgroundColor: COLORS.lime, paddingVertical: big ? 10 : 6,
      }}>
        <Text style={{ fontFamily: F.black, fontSize: big ? 20 : 16, color: COLORS.black }}>{value}</Text>
      </View>
      <Pressable
        onPress={() => set(value + 1)}
        style={{
          width: btn, height: btn, borderRadius: 12, borderWidth: 3, borderColor: COLORS.black,
          backgroundColor: COLORS.lime, alignItems: 'center', justifyContent: 'center',
          shadowColor: COLORS.black, shadowOffset: { width: 2, height: 2 }, shadowOpacity: 1, shadowRadius: 0,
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
  return (
    <Pressable
      onPress={onPress}
      style={{
        flex: 1, backgroundColor: bg, borderWidth: 3, borderColor: COLORS.black, borderRadius: 16,
        padding: 12, minHeight: 104,
        shadowColor: COLORS.black, shadowOffset: { width: 4, height: 4 }, shadowOpacity: 1, shadowRadius: 0, elevation: 3,
      }}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: fg, letterSpacing: 0.8 }}>{label.toUpperCase()}</Text>
        {sticker ? <Sticker text={sticker} variant="white" /> : null}
      </View>
      <Text style={{ fontFamily: F.black, fontSize: 27, color: fg, marginTop: 2 }} numberOfLines={1}>{value}</Text>
      {sub ? <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: fg, opacity: 0.85 }}>{sub}</Text> : null}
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
  const inner = <Sticker text={label} variant={variant} rotate={-1} />;
  if (!onPress) return inner;
  return <Pressable onPress={onPress} style={{ padding: 2 }}>{inner}</Pressable>;
}

export function ItemPhoto({ item, size = 84 }: { item: Item; size?: number }) {
  if (item.photoUri) {
    return (
      <Image
        source={{ uri: item.photoUri }}
        style={{
          width: size, height: size, borderRadius: 12, borderWidth: 3, borderColor: COLORS.black,
          backgroundColor: COLORS.bg,
        }}
        resizeMode="cover"
      />
    );
  }
  return (
    <View style={{
      width: size, height: size, borderRadius: 12, borderWidth: 3, borderColor: COLORS.black,
      backgroundColor: COLORS.bg, alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
      shadowColor: COLORS.purple, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
    }}>
      {size >= 64 ? (
        <View style={{ position: 'absolute', top: 0, right: 0 }}>
          <Halftone width={size * 0.62} height={size * 0.62} spacing={Math.max(9, size / 7)} maxR={2.6} opacity={0.5} />
        </View>
      ) : null}
      <CategoryArt category={item.category} size={size * 0.62} />
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 8, color: COLORS.black, letterSpacing: 0.5, marginTop: 1 }}>
        {(item.category || 'PART').toUpperCase().slice(0, 12)}
      </Text>
    </View>
  );
}

export function SuccessCheckPop({ popKey, size = 112 }: { popKey: number; size?: number }) {
  const scale = React.useRef(new Animated.Value(0.3)).current;
  const opacity = React.useRef(new Animated.Value(0)).current;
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
      <Text style={{ fontFamily: F.black, fontSize: size, color }}>{inr(value)}</Text>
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
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable
          onPress={(e) => e.stopPropagation()}
          style={{
            backgroundColor: COLORS.bg, borderTopWidth: 3, borderColor: COLORS.black,
            borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 16, maxHeight: '86%',
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <Text style={{ fontFamily: F.black, fontSize: 19, color: COLORS.black }}>{title}</Text>
            <Pressable
              onPress={onClose}
              style={{
                width: 40, height: 40, borderRadius: 10, borderWidth: 3, borderColor: COLORS.black,
                backgroundColor: COLORS.red, alignItems: 'center', justifyContent: 'center',
              }}
            >
              <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.white }}>✕</Text>
            </Pressable>
          </View>
          {children}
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
      width: size, height: size, borderRadius: size / 2, borderWidth: 3, borderColor: COLORS.black,
      backgroundColor: color, alignItems: 'center', justifyContent: 'center',
      shadowColor: COLORS.black, shadowOffset: { width: 2, height: 2 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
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

export function earningDateLine(ts: number): string {
  return dateFmt(ts);
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1, backgroundColor: 'rgba(10,10,10,0.55)', justifyContent: 'flex-end',
  },
});
