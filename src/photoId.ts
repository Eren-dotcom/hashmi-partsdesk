// ── Feature 2 (v1.2.3): identify-part-from-photo — pure core ────────────────
// Photo quality checks (dark / glare / blur / too-small, with retake tips),
// on-device image features (perceptual aHash + mean colour + edge energy),
// and honest confidence fusion. EVERYTHING here is pure and fixture-tested
// in Node; the RN side only supplies pixels (a ≤96px PNG analysis copy via
// expo-image-manipulator, decoded by decodePngRgba below). No pixels ever
// leave the device except through the pre-existing labelled cloud-OCR path.
//
// Honesty rules baked in:
//  • Image similarity is a WEAK signal. It can corroborate OCR evidence in
//    the reasons, but it NEVER raises a confidence band on its own and never
//    creates an exact-code claim. Exact OCR codes decide; looks only hint.
//  • Matching against reference photos uses LOCAL inventory photos only —
//    remote catalogue URLs are never fetched for hashing (offline-first).
//  • Quality 'unknown' (decode failed) is an explicit state, never a pass.

import { unzlibSync } from 'fflate'; // PNG IDAT is zlib-wrapped; fflate's inflateSync is raw DEFLATE

export interface RgbaImage {
  width: number;
  height: number;
  /** RGBA8 row-major, length width*height*4. */
  data: Uint8Array;
}

// ── Base64 → bytes (pure; RN has no dependable global atob across versions) ──
export function base64ToBytes(b64: string): Uint8Array {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = String(b64 || '').replace(/[^A-Za-z0-9+/=]/g, '');
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const ch of clean) {
    if (ch === '=') break;
    const v = abc.indexOf(ch);
    if (v < 0) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

// ── Minimal PNG decoder (8-bit, non-interlaced; gray/RGB/gray+alpha/RGBA) ───
// Sufficient for expo-image-manipulator PNG output. Anything else throws an
// honest error — callers treat that as quality 'unknown', never as a pass.
const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10];
const MAX_PIXELS = 1_000_000;

export function decodePngRgba(bytes: Uint8Array): RgbaImage {
  if (!bytes || bytes.length < 8 || PNG_SIG.some((b, i) => bytes[i] !== b)) {
    throw new Error('Not a PNG file');
  }
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let interlace = 0;
  const idatParts: Uint8Array[] = [];
  const u32 = (o: number) => ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
  while (off + 8 <= bytes.length) {
    const len = u32(off);
    const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
    const start = off + 8;
    if (start + len > bytes.length) throw new Error('Truncated PNG');
    if (type === 'IHDR') {
      width = u32(start);
      height = u32(start + 4);
      bitDepth = bytes[start + 8];
      colorType = bytes[start + 9];
      interlace = bytes[start + 12];
    } else if (type === 'IDAT') {
      idatParts.push(bytes.slice(start, start + len));
    } else if (type === 'IEND') {
      break;
    }
    off = start + len + 4; // skip CRC
  }
  if (!width || !height) throw new Error('PNG has no image header');
  if (width * height > MAX_PIXELS) throw new Error('PNG analysis copy too large');
  if (bitDepth !== 8) throw new Error(`Unsupported PNG bit depth ${bitDepth}`);
  if (interlace !== 0) throw new Error('Interlaced PNG not supported');
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (!channels) throw new Error(`Unsupported PNG colour type ${colorType}`);

  let total = 0;
  for (const p of idatParts) total += p.length;
  const z = new Uint8Array(total);
  let zo = 0;
  for (const p of idatParts) { z.set(p, zo); zo += p.length; }
  const raw = unzlibSync(z);
  const stride = width * channels;
  const expected = height * (stride + 1);
  if (raw.length < expected) throw new Error('Truncated PNG pixel data');

  // Unfilter rows, then expand to RGBA.
  const unfiltered = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowStart = y * (stride + 1) + 1;
    const outStart = y * stride;
    const priorStart = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? unfiltered[outStart + x - channels] : 0;
      const b = y > 0 ? unfiltered[priorStart + x] : 0;
      const c = x >= channels && y > 0 ? unfiltered[priorStart + x - channels] : 0;
      const v = raw[rowStart + x];
      let recon: number;
      switch (filter) {
        case 0: recon = v; break;
        case 1: recon = (v + a) & 0xff; break;
        case 2: recon = (v + b) & 0xff; break;
        case 3: recon = (v + ((a + b) >> 1)) & 0xff; break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          recon = (v + pred) & 0xff;
          break;
        }
        default: throw new Error(`Unknown PNG filter ${filter}`);
      }
      unfiltered[outStart + x] = recon;
    }
  }
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const s = i * channels;
    const d = i * 4;
    if (channels === 1) {
      const g = unfiltered[s];
      data[d] = g; data[d + 1] = g; data[d + 2] = g; data[d + 3] = 255;
    } else if (channels === 2) {
      data[d] = unfiltered[s]; data[d + 1] = unfiltered[s]; data[d + 2] = unfiltered[s]; data[d + 3] = unfiltered[s + 1];
    } else if (channels === 3) {
      data[d] = unfiltered[s]; data[d + 1] = unfiltered[s + 1]; data[d + 2] = unfiltered[s + 2]; data[d + 3] = 255;
    } else {
      data[d] = unfiltered[s]; data[d + 1] = unfiltered[s + 1]; data[d + 2] = unfiltered[s + 2]; data[d + 3] = unfiltered[s + 3];
    }
  }
  return { width, height, data };
}

// ── Photo quality ─────────────────────────────────────────────────────────────
export type PhotoQualityIssue = 'too-small' | 'dark' | 'glare' | 'blur';

export interface PhotoQuality {
  band: 'good' | 'usable' | 'poor' | 'unknown';
  issues: PhotoQualityIssue[];
  /** Human retake guidance, one per issue (never blocks — manual entry stays). */
  guidance: string[];
  meanLuminance: number; // 0..255, -1 when unknown
  clippedFraction: number; // share of near-white pixels (glare proxy), -1 unknown
  blurVariance: number; // Laplacian variance (higher = sharper), -1 unknown
}

const GUIDANCE: Record<PhotoQualityIssue, string> = {
  'too-small': 'Label is small in the frame — move closer so the text fills the photo, then retake.',
  dark: 'Too dark to read — retake in brighter light (daylight or a lamp facing the label).',
  glare: 'Glare is washing out the label — tilt the phone slightly and retake.',
  blur: 'Blurry — hold steady, tap the label to focus, or step back a little and retake.',
};

function luminanceStats(img: RgbaImage): { mean: number; clipped: number; lapVar: number; gradMean: number } {
  const { width: w, height: h, data } = img;
  const lum = new Float32Array(w * h);
  let sum = 0;
  let clipped = 0;
  for (let i = 0; i < w * h; i++) {
    const y = 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2];
    lum[i] = y;
    sum += y;
    if (y > 245) clipped++;
  }
  const mean = sum / Math.max(1, w * h);
  // Laplacian variance (blur proxy) + mean horizontal gradient (edge energy).
  let lapSum = 0;
  let lapSq = 0;
  let lapN = 0;
  let gradSum = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = lum[i - w] + lum[i + w] + lum[i - 1] + lum[i + 1] - 4 * lum[i];
      lapSum += lap;
      lapSq += lap * lap;
      lapN++;
      gradSum += Math.abs(lum[i + 1] - lum[i]);
    }
  }
  const lapMean = lapN ? lapSum / lapN : 0;
  const lapVar = lapN ? lapSq / lapN - lapMean * lapMean : 0;
  return { mean, clipped: clipped / Math.max(1, w * h), lapVar, gradMean: lapN ? gradSum / lapN : 0 };
}

export function assessPhotoQuality(
  img: RgbaImage | null,
  origDims?: { width: number; height: number } | null,
): PhotoQuality {
  if (!img || img.width < 8 || img.height < 8) {
    return { band: 'unknown', issues: [], guidance: ['Photo quality could not be checked on this device — you can still read it or type the label text.'], meanLuminance: -1, clippedFraction: -1, blurVariance: -1 };
  }
  const st = luminanceStats(img);
  const issues: PhotoQualityIssue[] = [];
  const minSide = origDims ? Math.min(origDims.width || 0, origDims.height || 0) : 0;
  if (minSide > 0 && minSide < 500) issues.push('too-small');
  if (st.mean < 55) issues.push('dark');
  if (st.clipped > 0.2) issues.push('glare');
  if (st.lapVar < 12) issues.push('blur');
  const band: PhotoQuality['band'] = issues.length === 0 ? 'good' : issues.length === 1 && issues[0] !== 'too-small' ? 'usable' : 'poor';
  return {
    band,
    issues,
    guidance: issues.map((i) => GUIDANCE[i]),
    meanLuminance: Math.round(st.mean),
    clippedFraction: Math.round(st.clipped * 1000) / 1000,
    blurVariance: Math.round(st.lapVar),
  };
}

// ── Image features: aHash + mean colour + edge energy ─────────────────────────
export interface ImageFeatures {
  /** 64-bit average-hash as 16 hex chars (8×8 block means vs overall mean). */
  aHash: string;
  meanR: number;
  meanG: number;
  meanB: number;
  /** Mean horizontal luminance gradient — texture/edge strength (0 = flat). */
  edgeEnergy: number;
}

export function computeImageFeatures(img: RgbaImage): ImageFeatures {
  const { width: w, height: h, data } = img;
  let r = 0, g = 0, b = 0;
  const blocks = new Float64Array(64);
  const counts = new Float64Array(64);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      r += data[i]; g += data[i + 1]; b += data[i + 2];
      const by = Math.min(7, Math.floor((y * 8) / h));
      const bx = Math.min(7, Math.floor((x * 8) / w));
      const lum = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      blocks[by * 8 + bx] += lum;
      counts[by * 8 + bx]++;
    }
  }
  const n = Math.max(1, w * h);
  const meanLum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / n;
  let bits = '';
  for (let k = 0; k < 64; k++) {
    const avg = counts[k] ? blocks[k] / counts[k] : 0;
    bits += avg > meanLum ? '1' : '0';
  }
  let hex = '';
  for (let k = 0; k < 64; k += 4) hex += parseInt(bits.slice(k, k + 4), 2).toString(16);
  const st = luminanceStats(img);
  return {
    aHash: hex,
    meanR: Math.round(r / n),
    meanG: Math.round(g / n),
    meanB: Math.round(b / n),
    edgeEnergy: Math.round(st.gradMean * 10) / 10,
  };
}

/**
 * Visual similarity 0..1. Weak signal by design: hash agreement dominates
 * only when both images actually have texture; near-uniform images (where
 * aHash degenerates) fall back to mean-colour closeness.
 */
export function imageSimilarity(a: ImageFeatures, b: ImageFeatures): number {
  const colourSim = 1 - (Math.abs(a.meanR - b.meanR) + Math.abs(a.meanG - b.meanG) + Math.abs(a.meanB - b.meanB)) / (3 * 255);
  // Flat images have degenerate hashes (every block ≈ the mean → all bits
  // identical), so hamming would be meaningless — colour decides instead.
  // (A half-and-half image is NOT flat: its hash is mixed, so this gate,
  // unlike a mean-gradient threshold, still compares its structure.)
  const degenerate = (hex: string) => /^0+$/.test(hex) || /^f+$/i.test(hex);
  if (degenerate(a.aHash) || degenerate(b.aHash)) return Math.round(colourSim * 1000) / 1000;
  // Per-bit hamming distance over the 64 hash bits.
  let bits = 0;
  for (let i = 0; i < 16; i++) {
    let x = parseInt(a.aHash[i] || '0', 16) ^ parseInt(b.aHash[i] || '0', 16);
    while (x) { bits += x & 1; x >>= 1; }
  }
  const hashSim = 1 - bits / 64;
  return Math.round((0.7 * hashSim + 0.3 * colourSim) * 1000) / 1000;
}

// ── Confidence fusion (honest caps) ───────────────────────────────────────────
export type PhotoBand = 'High' | 'Medium' | 'Low' | 'None';

export interface FusedBand {
  level: PhotoBand;
  imageSignal: 'exact-code' | 'corroborated' | 'weak-only' | 'none';
  note: string;
}

/**
 * Fuse the OCR-evidence band with optional visual similarity.
 * Rules (never fake-exact):
 *  • exact code → High stays High; the image never demotes or creates it.
 *  • Medium + strong visual match → Medium, with corroboration noted
 *    (image evidence alone never promotes anything to High).
 *  • Low/None + strong visual match → stays Low ('weak-only'): a look-alike
 *    photo is a hint for the user to check codes, not an identification.
 */
export function fusePhotoBand(input: {
  baseLevel: PhotoBand;
  exactCode: boolean;
  imageSimilarity?: number | null;
}): FusedBand {
  const sim = input.imageSimilarity;
  const pct = sim == null ? '' : `${Math.round(sim * 100)}%`;
  if (input.exactCode) {
    return { level: 'High', imageSignal: sim != null ? 'exact-code' : 'none', note: '' };
  }
  if (sim != null && sim >= 0.8 && input.baseLevel === 'Medium') {
    return { level: 'Medium', imageSignal: 'corroborated', note: `Looks like your reference photo (${pct} visual similarity) — weak corroboration only; the codes above decide.` };
  }
  if (sim != null && sim >= 0.85 && (input.baseLevel === 'Low' || input.baseLevel === 'None')) {
    return { level: 'Low', imageSignal: 'weak-only', note: `Visual look-alike only (${pct} similar to your photo) — not confirmed; check the OEM/brand codes before using.` };
  }
  if (sim != null && sim >= 0.8) {
    return { level: input.baseLevel, imageSignal: 'weak-only', note: `Some visual similarity (${pct}) — weak signal only.` };
  }
  return { level: input.baseLevel, imageSignal: sim != null ? 'weak-only' : 'none', note: '' };
}

const BAND_RANK: Record<PhotoBand, number> = { High: 3, Medium: 2, Low: 1, None: 0 };

/**
 * Stable within-evidence ordering: exact-code first, then band, then visual
 * similarity as a tiebreak only. Never drops or duplicates candidates and
 * never lets image similarity outrank stronger OCR evidence.
 */
export function rankWithImageSimilarity<T>(
  items: T[],
  get: (t: T) => { level: PhotoBand; exactCode?: boolean; imageSimilarity?: number | null },
): T[] {
  return items
    .map((item, index) => ({ item, index, key: get(item) }))
    .sort((a, b) => {
      const ea = a.key.exactCode ? 1 : 0;
      const eb = b.key.exactCode ? 1 : 0;
      if (ea !== eb) return eb - ea;
      const la = BAND_RANK[a.key.level] || 0;
      const lb = BAND_RANK[b.key.level] || 0;
      if (la !== lb) return lb - la;
      const sa = a.key.imageSimilarity ?? -1;
      const sb = b.key.imageSimilarity ?? -1;
      if (sa !== sb) return sb - sa;
      return a.index - b.index;
    })
    .map((x) => x.item);
}
