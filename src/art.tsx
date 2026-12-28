// ── HASHMI vector art library ────────────────────────────────────────────────
// All artwork is drawn in-repo with react-native-svg (bundled, no hotlinks,
// no third-party logos). Neo-brutalism: thick black strokes, flat lime /
// purple / white / red fills on transparent. Used by category tiles, brand
// tiles, photo placeholders, empty states, onboarding and the dashboard hero.

import React, { useMemo } from 'react';
import { View } from 'react-native';
import Svg, { Circle, G, Line, Path, Polygon, Polyline, Rect, Text as SvgText } from 'react-native-svg';
import { BRAND_ACCENTS, COLORS } from './constants';

const B = COLORS.black;
const L = COLORS.lime;
const P = COLORS.purple;
const W = COLORS.white;
const R = COLORS.red;

const SW = 2.7; // base stroke width in the 48x48 category viewBox

function gearPoints(cx: number, cy: number, rO: number, rI: number, teeth: number): string {
  const pts: string[] = [];
  const step = (Math.PI * 2) / (teeth * 2);
  for (let i = 0; i < teeth * 2; i++) {
    const r = i % 2 === 0 ? rO : rI;
    const a = i * step;
    pts.push(`${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`);
  }
  return pts.join(' ');
}

function polar(cx: number, cy: number, r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

/** Distinct flat illustration per category, drawn in a 48x48 box. */
export function CategoryArt({ category, size = 40 }: { category: string; size?: number }) {
  const c = (category || '').toLowerCase();
  const common = { stroke: B, strokeWidth: SW, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const };
  let body: React.ReactNode = null;

  if (c.includes('engine')) {
    body = (
      <G {...common}>
        <Polygon points="13,36 35,36 31.5,45 16.5,45" fill={P} />
        <Rect x={8} y={19} width={32} height={18} rx={3} fill={W} />
        <Rect x={14} y={10} width={20} height={10} rx={3} fill={L} />
        <Circle cx={19} cy={15} r={1.9} fill={B} stroke="none" />
        <Circle cx={24} cy={15} r={1.9} fill={B} stroke="none" />
        <Circle cx={29} cy={15} r={1.9} fill={B} stroke="none" />
        <Line x1={40} y1={24} x2={45} y2={24} strokeWidth={4} />
        <Line x1={45} y1={24} x2={45} y2={34} strokeWidth={4} />
      </G>
    );
  } else if (c.includes('brake')) {
    body = (
      <G {...common}>
        <Circle cx={23} cy={24} r={16} fill={W} />
        <Circle cx={23} cy={24} r={10.5} fill="none" />
        {([18, 90, 162, 234, 306] as number[]).map((a) => {
          const [x, y] = polar(23, 24, 7.2, a);
          return <Circle key={a} cx={x} cy={y} r={1.8} fill={B} stroke="none" />;
        })}
        <Circle cx={23} cy={24} r={4.2} fill={P} />
        <Rect x={34} y={11} width={9} height={15} rx={2.5} fill={R} />
      </G>
    );
  } else if (c.includes('suspension') || c.includes('shock')) {
    body = (
      <G {...common} fill="none">
        <Rect x={17} y={3.5} width={14} height={5.5} rx={2} fill={B} />
        <Line x1={24} y1={9} x2={24} y2={16} strokeWidth={4} />
        <Polyline points="12,19 36,23 12,27 36,31 12,35 36,39" stroke={P} strokeWidth={3.6} />
        <Line x1={24} y1={39} x2={24} y2={42.5} strokeWidth={4} />
        <Rect x={17} y={42.5} width={14} height={4.5} rx={2} fill={B} />
      </G>
    );
  } else if (c.includes('steering')) {
    body = (
      <G {...common}>
        <Circle cx={24} cy={24} r={16.5} fill={W} strokeWidth={3.2} />
        <Path d="M9.5 19 A16.5 16.5 0 0 1 38.5 19" fill="none" stroke={P} strokeWidth={4.2} />
        <Line x1={24} y1={24} x2={12.5} y2={31} strokeWidth={3.4} />
        <Line x1={24} y1={24} x2={35.5} y2={31} strokeWidth={3.4} />
        <Line x1={24} y1={24} x2={24} y2={39} strokeWidth={3.4} />
        <Circle cx={24} cy={24} r={4.6} fill={L} />
      </G>
    );
  } else if (c.includes('electrical') || c.includes('electric')) {
    body = (
      <G {...common}>
        <Polygon points="27,3 11,27 20.5,27 17,45 37,19 27.5,19" fill={L} />
        <Line x1={38} y1={6} x2={41} y2={10} stroke={P} strokeWidth={3} />
        <Line x1={42} y1={15} x2={45} y2={17} stroke={P} strokeWidth={3} />
      </G>
    );
  } else if (c.includes('filter')) {
    body = (
      <G {...common}>
        <Rect x={19} y={6} width={10} height={7} rx={2} fill={B} />
        <Rect x={14} y={13} width={20} height={30} rx={6} fill={W} />
        <Line x1={14} y1={23} x2={34} y2={23} stroke={P} strokeWidth={4.5} />
        <Line x1={14} y1={31} x2={34} y2={31} stroke={P} strokeWidth={4.5} />
        <Circle cx={24} cy={37.5} r={2.6} fill={L} strokeWidth={2} />
      </G>
    );
  } else if (c.includes('cooling') || c.includes('radiator')) {
    body = (
      <G {...common}>
        <Rect x={19} y={4} width={10} height={6} rx={2} fill={B} />
        <Rect x={7} y={10} width={34} height={30} rx={3} fill={W} />
        <Line x1={13} y1={18} x2={35} y2={18} strokeWidth={3} />
        <Line x1={13} y1={25} x2={35} y2={25} stroke={P} strokeWidth={3.4} />
        <Line x1={13} y1={32} x2={35} y2={32} strokeWidth={3} />
        <Line x1={7} y1={34} x2={3.5} y2={40} strokeWidth={3.6} />
        <Line x1={41} y1={34} x2={44.5} y2={40} strokeWidth={3.6} />
      </G>
    );
  } else if (c.includes('transmission') || c.includes('gearbox')) {
    body = (
      <G {...common}>
        <Polygon points={gearPoints(22, 24, 15, 11.5, 8)} fill={L} />
        <Circle cx={22} cy={24} r={5} fill={W} />
        <Rect x={34} y={20} width={10} height={8} rx={2} fill={P} />
      </G>
    );
  } else if (c.includes('clutch')) {
    body = (
      <G {...common}>
        <Circle cx={24} cy={24} r={16} fill={W} />
        <Circle cx={24} cy={24} r={11} fill="none" stroke={P} strokeWidth={4} />
        {([0, 60, 120, 180, 240, 300] as number[]).map((a) => {
          const [x1, y1] = polar(24, 24, 5, a);
          const [x2, y2] = polar(24, 24, 9.2, a);
          return <Line key={a} x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth={2.4} />;
        })}
        <Circle cx={24} cy={24} r={3.6} fill={B} />
      </G>
    );
  } else if (c.includes('exhaust')) {
    body = (
      <G {...common}>
        <Path d="M6 12 H27 a7 7 0 0 1 7 7 V28" fill="none" strokeWidth={5} />
        <Rect x={25} y={28} width={17} height={10} rx={5} fill={P} />
        <Rect x={31.5} y={38} width={4.5} height={5} fill={B} stroke="none" />
        <Circle cx={12} cy={12} r={2.2} fill={L} strokeWidth={2} />
        <Circle cx={19} cy={12} r={2.2} fill={L} strokeWidth={2} />
      </G>
    );
  } else if (c.includes('body') || c.includes('panel')) {
    body = (
      <G {...common}>
        <Polygon points="5,32 9,23 16,21 20,13.5 30,13.5 35,21 43,24.5 43,32" fill={P} />
        <Polygon points="21.5,16 29,16 32.5,21.5 20,21.5" fill={W} strokeWidth={2.2} />
        <Line x1={3} y1={39.5} x2={45} y2={39.5} strokeWidth={2.6} />
        <Circle cx={14.5} cy={33.5} r={5.2} fill={B} />
        <Circle cx={14.5} cy={33.5} r={2.1} fill={W} stroke="none" />
        <Circle cx={34.5} cy={33.5} r={5.2} fill={B} />
        <Circle cx={34.5} cy={33.5} r={2.1} fill={W} stroke="none" />
      </G>
    );
  } else if (c.includes('light')) {
    body = (
      <G {...common}>
        <Line x1={24} y1={2.5} x2={24} y2={7} stroke={P} strokeWidth={3.2} />
        <Line x1={8} y1={6.5} x2={11.5} y2={10} stroke={P} strokeWidth={3.2} />
        <Line x1={40} y1={6.5} x2={36.5} y2={10} stroke={P} strokeWidth={3.2} />
        <Line x1={4} y1={19} x2={8.5} y2={19} stroke={P} strokeWidth={3.2} />
        <Line x1={44} y1={19} x2={39.5} y2={19} stroke={P} strokeWidth={3.2} />
        <Circle cx={24} cy={20} r={9.5} fill={L} />
        <Path d="M19.5 22 l2.2-4.5 2.3 4.5 2.3-4.5" fill="none" strokeWidth={2.4} />
        <Rect x={19.5} y={29.5} width={9} height={4.5} rx={1.5} fill={B} />
        <Rect x={21.8} y={34} width={4.4} height={4} rx={1.5} fill={B} />
      </G>
    );
  } else if (c.includes('tyre') || c.includes('tire') || c.includes('wheel')) {
    body = (
      <G {...common}>
        <Circle cx={24} cy={24} r={16.5} fill={W} strokeWidth={5.5} />
        <Circle cx={24} cy={24} r={9} fill={L} />
        {([90, 162, 234, 306, 18] as number[]).map((a) => {
          const [x, y] = polar(24, 24, 6, a);
          return <Line key={a} x1={24} y1={24} x2={x} y2={y} strokeWidth={2.6} />;
        })}
        <Circle cx={24} cy={24} r={2.6} fill={B} stroke="none" />
      </G>
    );
  } else if (c.includes('battery')) {
    body = (
      <G {...common}>
        <Rect x={13} y={10} width={7} height={6} rx={1.5} fill={B} />
        <Rect x={28} y={10} width={7} height={6} rx={1.5} fill={R} />
        <Rect x={7.5} y={16} width={33} height={23} rx={3.5} fill={W} />
        <Polygon points="25.5,20.5 20,28.5 23.6,28.5 22.2,35 29,26.5 25.4,26.5" fill={L} strokeWidth={2.1} />
      </G>
    );
  } else if (c.includes('ac') || c.includes('air')) {
    body = (
      <G {...common} stroke={P}>
        {([0, 60, 120, 180, 240, 300] as number[]).map((a) => {
          const [x, y] = polar(24, 24, 16, a - 90);
          return (
            <G key={a}>
              <Line x1={24} y1={24} x2={x} y2={y} strokeWidth={3.4} />
              <Circle cx={x} cy={y} r={2.3} fill={P} stroke="none" />
            </G>
          );
        })}
        <Circle cx={24} cy={24} r={3.4} fill={B} stroke="none" />
      </G>
    );
  } else if (c.includes('interior') || c.includes('seat')) {
    body = (
      <G {...common}>
        <Rect x={13} y={3} width={10} height={6} rx={2.5} fill={B} />
        <Path d="M14 9 h8 v17 l18 7 v8 H24 l-10-5.5 Z" fill={P} />
        <Line x1={20} y1={30} x2={36} y2={36} stroke={W} strokeWidth={2.6} />
      </G>
    );
  } else if (c.includes('accessor')) {
    body = (
      <G {...common}>
        <Polygon points="9,9 25,9 41,23 25,39 9,25" fill={L} />
        <Circle cx={16.5} cy={16.5} r={3.2} fill={W} />
        <Line x1={21} y1={28} x2={31} y2={28} strokeWidth={2.6} />
        <Line x1={23.5} y1={33} x2={28.5} y2={33} strokeWidth={2.6} />
      </G>
    );
  } else if (c.includes('oil') || c.includes('fluid')) {
    body = (
      <G {...common}>
        <Rect x={20.5} y={4.5} width={7} height={4.5} rx={1.5} fill={R} />
        <Rect x={15} y={14} width={18} height={30} rx={4} fill={W} />
        <Polygon points="28,13 39,21 28,21" fill={P} />
        <Path d="M24 25 c2.8 3.6 4.6 5.6 4.6 8.2 a4.6 4.6 0 1 1 -9.2 0 C19.4 30.6 21.2 28.6 24 25 Z" fill={L} strokeWidth={2.2} />
      </G>
    );
  } else {
    body = (
      <G {...common}>
        <Polygon points={gearPoints(24, 24, 14, 10.5, 8)} fill={L} />
        <Circle cx={24} cy={24} r={4.6} fill={W} />
      </G>
    );
  }

  return (
    <Svg width={size} height={size} viewBox="0 0 48 48">
      {body}
    </Svg>
  );
}

const CATEGORY_BG: Record<string, string> = {
  engine: L, brake: W, suspension: P, steering: W, electrical: L, filters: W,
  cooling: L, transmission: W, clutch: P, exhaust: W, body: L, lighting: W,
  tyres: P, battery: L, ac: W, interior: L, accessories: P, oils: W,
};

function categoryAccent(category: string): string {
  const c = (category || '').toLowerCase();
  for (const k of Object.keys(CATEGORY_BG)) if (c.includes(k)) return CATEGORY_BG[k];
  return W;
}

/** Bordered sticker tile holding a category illustration. */
export function CategoryBadge({ category, size = 56 }: { category: string; size?: number }) {
  return (
    <View style={{
      width: size, height: size, borderRadius: Math.max(10, size * 0.24), borderWidth: 3, borderColor: B,
      backgroundColor: categoryAccent(category), alignItems: 'center', justifyContent: 'center',
      shadowColor: B, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
    }}>
      <CategoryArt category={category} size={size * 0.74} />
    </View>
  );
}

// ── Halftone backdrop ─────────────────────────────────────────────────────────
export function Halftone({
  width, height, color = B, spacing = 18, maxR = 5, opacity = 1,
}: {
  width: number; height: number; color?: string; spacing?: number; maxR?: number; opacity?: number;
}) {
  const dots = useMemo(() => {
    const out: Array<{ x: number; y: number; r: number }> = [];
    const cols = Math.ceil(width / spacing);
    const rows = Math.ceil(height / spacing);
    for (let ry = 0; ry < rows; ry++) {
      for (let rx = 0; rx < cols; rx++) {
        const t = 1 - (rx + ry * 1.4) / Math.max(1, cols + rows * 1.4);
        const r = Math.max(0.7, maxR * Math.pow(Math.max(0.08, t), 1.3));
        out.push({ x: rx * spacing + spacing / 2, y: ry * spacing + spacing / 2, r });
      }
    }
    return out;
  }, [width, height, spacing, maxR]);
  return (
    <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ opacity }}>
      {dots.map((d, i) => (
        <Circle key={i} cx={d.x} cy={d.y} r={d.r} fill={color} />
      ))}
    </Svg>
  );
}

// ── Brand mark: initials sticker (NOT a real logo) ────────────────────────────
const BRAND_PALETTE = [P, B, R, '#1B4F9C', L];

export function BrandMark({ name, size = 46 }: { name: string; size?: number }) {
  const initials = useMemo(() => {
    const words = (name || '?').trim().split(/\s+/).filter(Boolean);
    if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
    return (words[0] || '?').slice(0, 2).toUpperCase();
  }, [name]);
  const bg = useMemo(() => {
    const known = BRAND_ACCENTS[name];
    if (known) return known;
    let h = 0;
    for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
    return BRAND_PALETTE[h % BRAND_PALETTE.length];
  }, [name]);
  const fg = bg === L ? B : W;
  return (
    <View style={{
      width: size, height: size, borderRadius: Math.max(9, size * 0.24), borderWidth: 3, borderColor: B,
      backgroundColor: bg, alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
      shadowColor: B, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
    }}>
      <View style={{ position: 'absolute', top: -2, right: -2 }}>
        <Halftone width={size * 0.55} height={size * 0.55} spacing={7} maxR={2} color={fg} opacity={0.45} />
      </View>
      <Svg width={size} height={size} viewBox="0 0 48 48" style={{ position: 'absolute', alignItems: 'center', justifyContent: 'center' }}>
        <SvgText
          x="24" y="31" textAnchor="middle" fontSize="19" fontWeight="900" fill={fg}
          fontFamily="Poppins_900Black"
        >
          {initials}
        </SvgText>
      </Svg>
    </View>
  );
}

// ── Empty-state illustrations ─────────────────────────────────────────────────
export type ArtKind = 'inventory' | 'search' | 'invoice' | 'khata' | 'lowstock' | 'movements' | 'cart' | 'generic';

export function EmptyArt({ kind, size = 150 }: { kind: ArtKind; size?: number }) {
  const h = size * 0.72;
  const st = { stroke: B, strokeWidth: 3.4, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const };
  let body: React.ReactNode = null;

  if (kind === 'inventory') {
    body = (
      <G {...st}>
        <Rect x={10} y={40} width={42} height={34} rx={3} fill={W} />
        <Line x1={10} y1={52} x2={52} y2={52} />
        <Rect x={48} y={18} width={52} height={42} rx={3} fill={L} />
        <Line x1={74} y1={18} x2={74} y2={60} />
        <Rect x={62} y={56} width={36} height={26} rx={3} fill={P} />
        <Path d="M80 62 v14 M73 69 h14" stroke={W} strokeWidth={3.4} />
      </G>
    );
  } else if (kind === 'search') {
    body = (
      <G {...st}>
        <Rect x={58} y={46} width={48} height={34} rx={3} fill={L} />
        <Line x1={58} y1={59} x2={106} y2={59} />
        <Circle cx={44} cy={38} r={21} fill={W} strokeWidth={5} />
        <Line x1={60} y1={54} x2={78} y2={72} strokeWidth={7} />
        <Line x1={35} y1={38} x2={53} y2={38} stroke={P} strokeWidth={4} />
      </G>
    );
  } else if (kind === 'invoice') {
    body = (
      <G {...st}>
        <Polygon points="38,6 82,6 82,74 76,68 70,74 64,68 58,74 52,68 46,74 38,68" fill={W} />
        <Line x1={48} y1={20} x2={72} y2={20} stroke={P} strokeWidth={4.4} />
        <Line x1={48} y1={32} x2={72} y2={32} strokeWidth={3} />
        <Line x1={48} y1={42} x2={66} y2={42} strokeWidth={3} />
        <Circle cx={86} cy={66} r={14} fill={L} />
        <SvgText x={86} y={72} textAnchor="middle" fontSize={15} fontWeight="900" fill={B} fontFamily="Poppins_900Black">₹</SvgText>
      </G>
    );
  } else if (kind === 'khata') {
    body = (
      <G {...st}>
        <Rect x={26} y={10} width={58} height={68} rx={7} fill={P} />
        <Rect x={36} y={20} width={38} height={48} rx={3} fill={W} />
        <Line x1={44} y1={32} x2={66} y2={32} strokeWidth={3} />
        <Line x1={44} y1={42} x2={66} y2={42} strokeWidth={3} />
        <Line x1={44} y1={52} x2={58} y2={52} strokeWidth={3} />
        <Circle cx={88} cy={66} r={14} fill={L} />
        <SvgText x={88} y={72} textAnchor="middle" fontSize={15} fontWeight="900" fill={B} fontFamily="Poppins_900Black">₹</SvgText>
      </G>
    );
  } else if (kind === 'lowstock') {
    body = (
      <G {...st}>
        <Rect x={22} y={14} width={26} height={24} rx={3} fill={L} />
        <Rect x={52} y={22} width={22} height={16} rx={3} fill={W} />
        <Rect x={14} y={40} width={92} height={9} rx={3} fill={B} />
        <Rect x={30} y={52} width={30} height={20} rx={3} fill={P} />
        <Circle cx={92} cy={26} r={15} fill={L} />
        <Path d="M84 26 l6 6 10-11" fill="none" strokeWidth={4.2} />
      </G>
    );
  } else if (kind === 'movements') {
    body = (
      <G {...st} fill="none">
        <Path d="M22 36 A30 30 0 0 1 78 24" stroke={P} strokeWidth={7} />
        <Polygon points="66,12 90,22 68,34" fill={B} stroke="none" />
        <Path d="M98 52 A30 30 0 0 1 42 64" stroke={L} strokeWidth={7} />
        <Polygon points="54,76 30,66 52,54" fill={B} stroke="none" />
      </G>
    );
  } else if (kind === 'cart') {
    body = (
      <G {...st}>
        <Line x1={8} y1={18} x2={20} y2={18} strokeWidth={5} />
        <Polygon points="18,18 104,18 96,50 28,50" fill={W} />
        <Line x1={30} y1={50} x2={26} y2={64} strokeWidth={4.4} />
        <Circle cx={38} cy={70} r={5.5} fill={B} />
        <Circle cx={82} cy={70} r={5.5} fill={B} />
        <Circle cx={96} cy={30} r={13} fill={L} />
        <SvgText x={96} y={36} textAnchor="middle" fontSize={14} fontWeight="900" fill={B} fontFamily="Poppins_900Black">₹</SvgText>
      </G>
    );
  } else {
    body = (
      <G {...st}>
        <Rect x={34} y={14} width={52} height={60} rx={10} fill={B} />
        <Rect x={50} y={30} width={8} height={28} rx={3} fill={L} stroke="none" />
        <Rect x={62} y={30} width={8} height={28} rx={3} fill={L} stroke="none" />
        <Rect x={50} y={40} width={20} height={7} rx={3} fill={L} stroke="none" />
        <Circle cx={26} cy={24} r={3.4} fill={P} stroke="none" />
        <Circle cx={96} cy={62} r={3.4} fill={P} stroke="none" />
      </G>
    );
  }

  return (
    <Svg width={size} height={h} viewBox="0 0 120 88">
      {body}
    </Svg>
  );
}

// ── Onboarding scenes ─────────────────────────────────────────────────────────
export function OnboardingArt({ index, size = 230 }: { index: number; size?: number }) {
  const h = size * 0.78;
  const st = { stroke: B, strokeWidth: 4, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const };
  let body: React.ReactNode = null;

  if (index === 0) {
    // Phone scanning a barcode
    const bars = [62, 70, 76, 84, 90, 98, 104, 112, 118, 126, 132, 140, 148];
    body = (
      <G {...st}>
        <Rect x={66} y={8} width={88} height={164} rx={14} fill={W} />
        <Rect x={78} y={26} width={64} height={100} rx={8} fill={L} strokeWidth={3} />
        {bars.map((x, i) => (
          <Line key={i} x1={x} y1={52} x2={x} y2={100} strokeWidth={i % 3 === 0 ? 4.5 : 2.6} />
        ))}
        <Rect x={78} y={72} width={64} height={5} fill={R} stroke="none" />
        <Path d="M58 44 V30 h14 M144 30 h14 v14 M158 108 v14 h-14 M72 122 H58 v-14" fill="none" stroke={P} strokeWidth={6} />
        <Circle cx={110} cy={148} r={6} fill={B} stroke="none" />
        <Polygon points="30,40 36,54 50,56 38,64 42,78 30,68 18,78 22,64 10,56 24,54" fill={P} strokeWidth={3.4} />
      </G>
    );
  } else if (index === 1) {
    // Invoice paper with ₹ badge
    body = (
      <G {...st}>
        <Polygon points="52,8 148,8 148,158 136,146 124,158 112,146 100,158 88,146 76,158 64,146 52,158" fill={W} />
        <Rect x={52} y={8} width={96} height={26} fill={P} strokeWidth={3.4} />
        <SvgText x={100} y={27} textAnchor="middle" fontSize={14} fontWeight="900" fill={W} fontFamily="Poppins_900Black">HSH-0001</SvgText>
        <Line x1={68} y1={52} x2={132} y2={52} />
        <Line x1={68} y1={68} x2={116} y2={68} strokeWidth={3.2} />
        <Line x1={68} y1={84} x2={124} y2={84} strokeWidth={3.2} />
        <Line x1={68} y1={100} x2={104} y2={100} strokeWidth={3.2} />
        <Rect x={68} y={114} width={64} height={16} rx={4} fill={L} strokeWidth={3.2} />
        <Circle cx={150} cy={140} r={24} fill={L} />
        <SvgText x={150} y={149} textAnchor="middle" fontSize={24} fontWeight="900" fill={B} fontFamily="Poppins_900Black">₹</SvgText>
        <Path d="M24 118 l7 7 13-14" fill="none" stroke={P} strokeWidth={6} />
      </G>
    );
  } else {
    // Ledger + boxes + big check
    body = (
      <G {...st}>
        <Rect x={84} y={26} width={86} height={118} rx={10} fill={P} />
        <Rect x={98} y={42} width={58} height={86} rx={6} fill={W} />
        <Line x1={110} y1={62} x2={144} y2={62} strokeWidth={3.4} />
        <Line x1={110} y1={78} x2={144} y2={78} strokeWidth={3.4} />
        <Line x1={110} y1={94} x2={132} y2={94} strokeWidth={3.4} />
        <Rect x={18} y={88} width={54} height={46} rx={5} fill={L} />
        <Line x1={18} y1={106} x2={72} y2={106} strokeWidth={3.4} />
        <Line x1={45} y1={88} x2={45} y2={134} strokeWidth={3.4} />
        <Rect x={30} y={46} width={44} height={38} rx={5} fill={W} />
        <Line x1={30} y1={61} x2={74} y2={61} strokeWidth={3.4} />
        <Circle cx={52} cy={152} r={21} fill={L} />
        <Path d="M41 152 l8 8 15-16" fill="none" strokeWidth={5.4} />
      </G>
    );
  }

  return (
    <Svg width={size} height={h} viewBox="0 0 220 180">
      {body}
    </Svg>
  );
}

/** Static success sticker artwork (animated by SuccessCheckPop in components). */
export function SuccessCheckArt({ size = 96 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Circle cx={50} cy={50} r={44} fill={L} stroke={B} strokeWidth={5} />
      <Circle cx={50} cy={50} r={30} fill={W} stroke={B} strokeWidth={3.4} />
      <Path d="M34 52 l11 11 22-25" fill="none" stroke={P} strokeWidth={9} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}
