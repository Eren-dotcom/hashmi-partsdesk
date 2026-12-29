// ── Device & network services ──────────────────────────────────────────────────
// Photos (persistent copies), document picking, internet part search, OCR.space
// invoice OCR, QR data URLs, PDF generation (expo-print), sharing, WhatsApp,
// UPI links and Hindi/English text. Everything here is a REAL call — errors
// are thrown/returned honestly, never replaced with invented data.

import { Directory, File, Paths } from 'expo-file-system';
import * as ImageManipulator from 'expo-image-manipulator';
import { assessPhotoQuality, base64ToBytes, computeImageFeatures, decodePngRgba, type ImageFeatures, type PhotoQuality } from './photoId';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { CameraView } from 'expo-camera';
import NetInfo from '@react-native-community/netinfo';
import QRCode from 'qrcode';
import { Linking } from 'react-native';
import { Invoice, InvoiceLine, Item, ShopSettings, locationPath } from './types';
import { inr, splitCodeTokens, uid } from './format';
import { parseCsv } from './format';

// ── File helpers (SDK 58 File/Directory API) ───────────────────────────────────
function ensureDir(dir: Directory): Directory {
  try { dir.create({ intermediates: true, idempotent: true }); } catch { /* exists */ }
  return dir;
}

export function hashmiPhotosDir(): Directory {
  return ensureDir(new Directory(Paths.document, 'Hashmi', 'photos'));
}

export async function persistPhoto(uri: string, prefix = 'part'): Promise<string> {
  if (!uri) return '';
  if (uri.startsWith(Paths.document.uri)) return uri;
  const ext = (uri.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
  const dest = new File(hashmiPhotosDir(), `${prefix}-${uid()}.${ext}`);
  try {
    const src = new File(uri);
    if (!src.exists) return uri;
    await src.copy(dest);
    return dest.uri;
  } catch {
    // Fallback: stream the bytes across (picker cache URIs can be finicky).
    try {
      const bytes = new Uint8Array(await new File(uri).arrayBuffer());
      if (bytes.length) {
        try { if (dest.exists) dest.delete(); } catch { /* noop */ }
        dest.create({ intermediates: true });
        await dest.write(bytes);
        return dest.uri;
      }
    } catch { /* give up below */ }
    return uri; // last resort: original URI (may be cache-scoped)
  }
}

export async function fetchImageToFile(url: string): Promise<string | null> {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    if (!buf.length) return null;
    const ext = (url.split('?')[0].split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
    const dest = new File(hashmiPhotosDir(), `web-${uid()}.${ext}`);
    try { if (dest.exists) dest.delete(); } catch { /* noop */ }
    dest.create({ intermediates: true });
    await dest.write(buf);
    return dest.uri;
  } catch {
    return null;
  }
}

export async function writeExportFile(filename: string, content: string): Promise<string> {
  const dir = ensureDir(new Directory(Paths.cache, 'HashmiExports'));
  const f = new File(dir, filename);
  try { if (f.exists) f.delete(); } catch { /* noop */ }
  f.create({ intermediates: true });
  await f.write(content);
  return f.uri;
}

export async function readTextFile(uri: string): Promise<string> {
  const f = new File(uri);
  return f.text();
}

export async function readFileBytes(uri: string): Promise<Uint8Array> {
  const f = new File(uri);
  const buf = await f.arrayBuffer();
  return new Uint8Array(buf);
}

export async function shareFile(uri: string, dialogTitle: string, mimeType?: string): Promise<boolean> {
  const available = await Sharing.isAvailableAsync().catch(() => false);
  if (!available) return false;
  await Sharing.shareAsync(uri, {
    dialogTitle,
    mimeType: mimeType || guessMime(uri),
    UTI: mimeType === 'application/pdf' ? 'com.adobe.pdf' : undefined,
  });
  return true;
}

function guessMime(uri: string): string {
  if (uri.endsWith('.pdf')) return 'application/pdf';
  if (uri.endsWith('.json')) return 'application/json';
  if (uri.endsWith('.csv')) return 'text/csv';
  if (uri.endsWith('.txt')) return 'text/plain';
  return 'application/octet-stream';
}

// ── Pickers ────────────────────────────────────────────────────────────────────
export interface PickedPhotoInfo { uri: string; width: number; height: number }

/** Like pickPhoto but also returns the ORIGINAL pixel dimensions (used by the
 *  photo-quality 'too-small' check; the analysis copy itself is downscaled). */
export async function pickPhotoWithInfo(source: 'camera' | 'gallery'): Promise<PickedPhotoInfo | null> {
  if (source === 'camera') {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      // Honest denial (never a silent no-op): say what happened + the fix.
      throw new Error(perm.canAskAgain
        ? 'Camera permission was denied. Tap again and choose Allow — or open Android Settings → Apps → Hashmi → Permissions and allow Camera.'
        : 'Camera permission is turned off for Hashmi. Open Android Settings → Apps → Hashmi → Permissions and allow Camera, then try again — or use Gallery / type the code manually.');
    }
    const res = await ImagePicker.launchCameraAsync({
      mediaTypes: 'images', quality: 0.7, allowsEditing: false,
    });
    if (res.canceled || !res.assets?.length) return null;
    const a0 = res.assets[0];
    return { uri: a0.uri, width: a0.width || 0, height: a0.height || 0 };
  }
  const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) {
    throw new Error(perm.canAskAgain
      ? 'Photos permission was denied. Tap again and choose Allow — or open Android Settings → Apps → Hashmi → Permissions and allow Photos.'
      : 'Photos permission is turned off for Hashmi. Open Android Settings → Apps → Hashmi → Permissions and allow Photos, then try again — or take a photo with the camera instead.');
  }
  const res = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: 'images', quality: 0.7, allowsEditing: false,
  });
  if (res.canceled || !res.assets?.length) return null;
  const a0 = res.assets[0];
  return { uri: a0.uri, width: a0.width || 0, height: a0.height || 0 };
}

export async function pickPhoto(source: 'camera' | 'gallery'): Promise<string | null> {
  const info = await pickPhotoWithInfo(source);
  return info ? info.uri : null;
}

/**
 * Feature 2: on-device photo quality + image features from a ≤96px PNG
 * analysis copy. Best-effort by design — any failure returns null and the
 * OCR flow continues exactly as before (quality simply stays 'unknown').
 * The photo itself never leaves the device here.
 */
export async function analyseCapturePhoto(
  uri: string,
  origDims?: { width: number; height: number } | null,
): Promise<{ quality: PhotoQuality; features: ImageFeatures } | null> {
  // On-device only: remote (https) catalogue images are never fetched or
  // hashed — analysis runs solely on local photos (capture + saved stock).
  if (!uri.startsWith('file://')) return null;
  try {
    const out = await ImageManipulator.manipulateAsync(
      uri,
      [{ resize: { width: 96 } }],
      { format: ImageManipulator.SaveFormat.PNG, base64: true },
    );
    if (!out?.base64) return null;
    const img = decodePngRgba(base64ToBytes(out.base64));
    return { quality: assessPhotoQuality(img, origDims || null), features: computeImageFeatures(img) };
  } catch {
    return null;
  }
}

/** ML Kit document scanner (expo-camera) — best for supplier invoices. */
export async function scanInvoiceDocument(): Promise<string | null> {
  try {
    const result = await CameraView.scanDocumentAsync({ requestPdf: false });
    if (result && result.pages.length) return result.pages[0];
    return null;
  } catch {
    return null;
  }
}

export async function pickDocumentFile(types: string[]): Promise<{ uri: string; name: string; size?: number } | null> {
  const res = await DocumentPicker.getDocumentAsync({
    type: types,
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (res.canceled || !res.assets?.length) return null;
  const a = res.assets[0];
  return { uri: a.uri, name: a.name || 'file', size: typeof a.size === 'number' ? a.size : undefined };
}

/** A8: backups over 32 MB are refused by SIZE before any read/parse (real
 *  Hashmi backups are ~1–2 MB). Keep in sync with BACKUP_MAX_BYTES in db.ts,
 *  which re-checks the parsed data at the write choke point. */
export const BACKUP_PICK_MAX_BYTES = 32 * 1024 * 1024;

export async function pickBackupJson(): Promise<any> {
  const picked = await pickDocumentFile(['application/json', 'text/plain', '*/*']);
  if (!picked) return null;
  // Stat BEFORE reading: picker asset size first, else File info. If stat is
  // unavailable we fall through to the read — importAllData still enforces
  // the same cap before any database write — but an oversized file that we
  // CAN measure is rejected here, unread.
  let size = picked.size;
  if (typeof size !== 'number') {
    try {
      const info = new File(picked.uri).info();
      if (info?.exists && typeof info.size === 'number') size = info.size;
    } catch { /* stat unavailable — the db.ts guard still applies */ }
  }
  if (typeof size === 'number' && size > BACKUP_PICK_MAX_BYTES) {
    throw new Error('That backup is larger than 32 MB — import cancelled before reading. (Real Hashmi backups are usually under 2 MB.)');
  }
  const text = await readTextFile(picked.uri);
  return JSON.parse(text);
}

export async function pickCsvRows(): Promise<Record<string, string>[] | null> {
  const picked = await pickDocumentFile(['text/csv', 'text/plain', '*/*']);
  if (!picked) return null;
  const text = await readTextFile(picked.uri);
  return parseCsv(text);
}

// ── Scanned code parsing (QR JSON / URL / raw SKU / OEM) ───────────────────────
export interface ParsedCode {
  raw: string;
  kind: 'json' | 'url' | 'sku';
  sku: string;
  name: string;
  price: number;
  brand: string;
  oem: string;
  customerId: string;
  phone: string;
  poNo: string;
  invoiceNo: string;
  type: string;
}

export function parseScannedCode(rawInput: string): ParsedCode {
  const raw = (rawInput || '').trim();
  const toks = splitCodeTokens(raw);
  const firstByKind = (k: string) => (toks.find((t) => t.kind === k)?.token || '').toUpperCase();
  const base: ParsedCode = {
    // NEVER dump a combined "29932596 28860010690" into one field: assign the
    // SKU-kind token (or the first token) to sku, digit tokens by kind.
    raw, kind: 'sku',
    sku: (toks.find((t) => t.kind === 'sku')?.token || toks[0]?.token || raw).toUpperCase().slice(0, 64),
    name: '', price: 0, brand: '',
    oem: firstByKind('oem'), customerId: '', phone: '', poNo: '', invoiceNo: '', type: '',
  };
  if (!raw) return base;
  if (raw.startsWith('{')) {
    try {
      const j = JSON.parse(raw);
      const get = (...keys: string[]) => {
        for (const k of keys) if (j[k] !== undefined && j[k] !== '') return String(j[k]);
        return '';
      };
      const price = parseFloat(get('price', 'sellingPrice', 'mrp'));
      return {
        ...base, kind: 'json', type: get('type'),
        sku: get('sku', 'SKU', 'code', 'barcode'),
        name: get('name', 'part', 'title'),
        price: isFinite(price) ? price : 0,
        brand: get('brand'), oem: get('oem', 'OEM'),
        customerId: get('customerId', 'customer'),
        phone: get('phone', 'mobile'),
        poNo: get('po', 'poNo'), invoiceNo: get('invoice', 'invoiceNo'),
      };
    } catch { /* fall through to raw */ }
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || raw.includes('sku=') || raw.includes('code=')) {
    try {
      const url = new URL(raw.includes('://') ? raw : `https://scan.local/?${raw}`);
      const g = (k: string) => url.searchParams.get(k) || '';
      const price = parseFloat(g('price') || g('mrp'));
      const type = (url.protocol || '').replace(':', '');
      return {
        ...base, kind: 'url', type,
        sku: (g('sku') || g('code') || g('id') || '').toUpperCase(),
        name: g('name') || g('part') || '',
        price: isFinite(price) ? price : 0,
        brand: g('brand'), oem: g('oem'),
        customerId: g('customer') || g('customerId'),
        phone: g('phone') || g('mobile'),
        poNo: g('po') || g('poNo'), invoiceNo: g('invoice') || '',
      };
    } catch { /* raw */ }
  }
  return base;
}

// ── Internet search fallback (real APIs, honest errors) ────────────────────────
export interface InternetSuggestion {
  source: string;
  title: string;
  brand: string;
  price: number;
  sku: string;
  url: string;
}

export interface InternetSearchResult {
  results: InternetSuggestion[];
  error: string | null;
  offline: boolean;
}

async function fetchJson(url: string, timeoutMs = 9000): Promise<any> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

export async function isOnline(): Promise<boolean> {
  try {
    const s = await NetInfo.fetch();
    return !!s.isConnected && s.isInternetReachable !== false;
  } catch {
    return true;
  }
}

/**
 * Looks a code/name up on the internet:
 *  1. UPCitemdb trial lookup (numeric barcodes)
 *  2. DuckDuckGo Instant Answer API (names / OEM / SKU text)
 * Returns real results only; offline/API failure comes back as an error string.
 */
export async function searchInternet(code: string): Promise<InternetSearchResult> {
  const q = (code || '').trim();
  if (!q) return { results: [], error: 'Enter a code or name first', offline: false };
  const online = await isOnline();
  if (!online) return { results: [], error: 'You are offline. Auto-fill needs internet — enter details manually.', offline: true };

  const results: InternetSuggestion[] = [];
  if (/^\d{8,14}$/.test(q)) {
    try {
      // UPCitemdb FREE plan endpoint — keyless, configured in lookup.ts
      // FREE_BARCODE_APIS (keep in sync; the paid /prod/v1 is never used).
      const j = await fetchJson(`https://api.upcitemdb.com/prod/trial/lookup?upc=${encodeURIComponent(q)}`);
      const item = j?.items?.[0];
      if (item) {
        const price = parseFloat(item.lowest_record_price || item.highest_record_price || '');
        results.push({
          source: 'UPCitemdb',
          title: String(item.title || ''),
          brand: String(item.brand || ''),
          price: isFinite(price) ? price : 0,
          sku: q,
          url: '',
        });
      }
    } catch { /* fall through to DuckDuckGo */ }
  }
  if (!results.length) {
    try {
      const j = await fetchJson(
        `https://api.duckduckgo.com/?q=${encodeURIComponent(q + ' car spare part')}&format=json&no_html=1&skip_disambig=1`,
      );
      const heading = String(j?.Heading || '');
      const abs = String(j?.AbstractText || '');
      if (heading || abs) {
        results.push({
          source: 'DuckDuckGo',
          title: heading || q,
          brand: '',
          price: 0,
          sku: q,
          url: String(j?.AbstractURL || ''),
        });
        void abs;
      }
      const rel = Array.isArray(j?.RelatedTopics) ? j.RelatedTopics : [];
      for (const r of rel.slice(0, 4)) {
        const txt = String(r?.Text || r?.Name || '');
        if (txt) {
          results.push({
            source: 'DuckDuckGo',
            title: txt.split(' - ')[0].slice(0, 120),
            brand: '', price: 0, sku: q, url: String(r?.FirstURL || ''),
          });
        }
      }
    } catch (e: any) {
      return { results, error: `Internet search failed: ${e?.message || 'network error'}`, offline: false };
    }
  }
  if (!results.length) {
    return { results, error: 'No internet result for this code. Enter the details manually — nothing was invented.', offline: false };
  }
  return { results, error: null, offline: false };
}

// ── OCR (OCR.space) — supplier invoices + gallery barcode fallback ─────────────
export interface OcrLine {
  name: string;
  sku: string;
  qty: number;
  purchasePrice: number;
}

export interface OcrResult {
  lines: OcrLine[];
  rawText: string;
  /** Which engine actually read the image (honest labelling in review UI). */
  source?: 'mlkit-latin' | 'mlkit-devanagari' | 'cloud';
  sourceLabel?: string;
}

/**
 * OFFLINE-FIRST OCR: Google ML Kit on-device runs first (Latin bundled; the
 * Devanagari script is tried when `script` asks for Hindi). The cloud OCR
 * (ocrImageFile) is used ONLY when ML Kit is unavailable in this build or
 * yields nothing usable — and the result is labelled with its true source.
 * Callers MUST show the editable review screen; nothing here saves anything.
 */
/** ML Kit's on-device decoder rejects some gallery formats (e.g. HEIC);
 *  normalize to JPEG so recognition actually runs instead of failing
 *  silently. Falls back to the original URI on any transcode problem. */
async function ensureOcrJpeg(uri: string): Promise<string> {
  try {
    const out = await ImageManipulator.manipulateAsync(uri, [], { compress: 0.9, format: ImageManipulator.SaveFormat.JPEG });
    return out?.uri || uri;
  } catch { return uri; }
}

export async function ocrImageSmart(
  uri: string,
  apiKey: string,
  opts: { script?: 'Latin' | 'Devanagari' | 'Auto' } = {},
): Promise<OcrResult> {
  const [{ recognizeOnDevice, getLastMlkitError }, { chooseOcrSource, ocrTextUsable }] = await Promise.all([
    import('./mlkit'),
    import('./features'),
  ]);
  // 'Auto' (smart OCR default): try Latin, and if that reads nothing usable
  // (typical for a Hindi/Devanagari label) try the Devanagari recognizer on
  // the same image before any cloud call is even considered.
  const order: Array<'Latin' | 'Devanagari'> = opts.script === 'Devanagari'
    ? ['Devanagari', 'Latin']
    : opts.script === 'Auto' ? ['Latin', 'Devanagari'] : ['Latin'];
  let mlkitText: string | null = null;
  let mlkitSource: 'mlkit-latin' | 'mlkit-devanagari' | null = null;
  const tryMlkit = async (u: string) => {
    for (const sc of order) {
      const r = await recognizeOnDevice(u, sc).catch(() => null);
      if (r) {
        mlkitText = r.text;
        mlkitSource = r.source;
        if (ocrTextUsable(r.text)) break;
      }
    }
  };
  await tryMlkit(uri);
  let ocrUri = uri;
  if (!mlkitText) {
    // Bug 10: first attempt read nothing — retry once on a JPEG-normalized
    // copy (HEIC/odd gallery formats decode-fail silently in ML Kit).
    ocrUri = await ensureOcrJpeg(uri);
    if (ocrUri !== uri) await tryMlkit(ocrUri);
  }
  const mlkitError = getLastMlkitError();
  let cloudText: string | null = null;
  let cloudAttempted = false;
  let cloudError = '';
  if (!mlkitText || !ocrTextUsable(mlkitText)) {
    cloudAttempted = true;
    try {
      const c = await ocrImageFile(ocrUri, apiKey);
      cloudText = c.rawText;
    } catch (e: any) {
      cloudError = e?.message || 'Cloud OCR unavailable';
    }
  }
  const choice = chooseOcrSource({ mlkitText, mlkitSource, cloudText, cloudAttempted });
  if (choice.source === 'none') {
    // Bug 10: say WHICH engine failed and why — never a silent nothing.
    const parts: string[] = [];
    parts.push(mlkitError ? `ML Kit on-device OCR failed (${mlkitError})` : 'ML Kit on-device OCR read no text from this image');
    if (cloudError) parts.push(`OCR.space fallback also failed (${cloudError})`);
    parts.push('Retake the photo in daylight, or type the text manually below.');
    throw new Error(parts.join(' '));
  }
  return {
    lines: parseOcrLines(choice.text),
    rawText: choice.text,
    source: choice.source === 'cloud' ? 'cloud' : choice.source,
    sourceLabel: choice.label,
  };
}

export async function ocrImageFile(uri: string, apiKey: string): Promise<OcrResult> {
  const online = await isOnline();
  const key = (apiKey || '').trim() || 'helloworld';
  if (!online) throw new Error('OFFLINE: OCR needs internet. Use manual line entry below — it works fully offline.');
  const form = new FormData();
  form.append('file', { uri, name: 'invoice.jpg', type: 'image/jpeg' } as any);
  form.append('apikey', key);
  form.append('isTable', 'true');
  form.append('scale', 'true');
  form.append('OCREngine', '2');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 45000);
  let res: Response;
  try {
    res = await fetch('https://api.ocr.space/parse/image', { method: 'POST', body: form, signal: ctrl.signal });
  } catch (e:any) {
    clearTimeout(t);
    throw new Error(`OCR request failed (${e?.message || 'network'}). Check internet or enter lines manually.`);
  }
  clearTimeout(t);
  const j = await res.json().catch(() => null);
  if (!res.ok || !j) throw new Error(`OCR service returned HTTP ${res.status}. Enter lines manually.`);
  if (j.IsErroredOnProcessing) {
    throw new Error(`OCR failed: ${String(j.ErrorMessage || 'could not read image')}. Retake in daylight or enter lines manually.`);
  }
  const text: string = j?.ParsedResults?.[0]?.ParsedText || '';
  if (!text.trim()) throw new Error('OCR read no text from this image. Retake in daylight or enter lines manually.');
  return { lines: parseOcrLines(text), rawText: text, source: 'cloud', sourceLabel: 'Cloud OCR (OCR.space)' };
}

/** Heuristic line parser: "Brake Pad HS-BP-2041  4 x 850" / "Oil Filter 10 349.00". */
export function parseOcrLines(text: string): OcrLine[] {
  const out: OcrLine[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length < 3) continue;
    if (/^(invoice|bill|tax|total|subtotal|gst|cgst|sgst|igst|amount|date|phone|address|signature)/i.test(line)) continue;
    const numbers = line.match(/\d+(?:\.\d{1,2})?/g) || [];
    if (!numbers.length) continue;
    let qty = 1;
    let price = 0;
    const qtyMatch = line.match(/(\d+)\s*(?:x|pcs|pc|nos|units?)\b/i);
    if (qtyMatch) qty = Math.max(1, parseInt(qtyMatch[1], 10) || 1);
    else if (numbers.length >= 2) qty = Math.max(1, parseInt(numbers[numbers.length - 2], 10) || 1);
    price = parseFloat(numbers[numbers.length - 1]) || 0;
    if (qtyMatch && numbers.length >= 2) {
      const beforeQty = line.slice(0, qtyMatch.index).match(/[\d.]+/g) || [];
      void beforeQty;
    }
    const skuMatch = line.match(/\b([A-Z]{1,5}[-/]?[A-Z0-9]{2,}[-/]?[A-Z0-9]*)\b/);
    const sku = skuMatch && /[-/]|\d/.test(skuMatch[1]) ? skuMatch[1] : '';
    const name = line
      .replace(/₹|Rs\.?/gi, '')
      .replace(/\d+(?:\.\d{1,2})?/g, '')
      .replace(/\s{2,}/g, ' ')
      .replace(/[x×]\s*$/i, '')
      .trim()
      .replace(/[-–|]+$/g, '')
      .trim();
    if (!name || name.length < 2) continue;
    out.push({ name: name.slice(0, 80), sku, qty, purchasePrice: Math.round(price) });
  }
  return out.slice(0, 50);
}

/**
 * Gallery fallback for the scanner: a photo of a barcode/QR has no native
 * decoder in this build, so we OCR the image and extract the most
 * code-like token. Returns '' when nothing code-like is found (caller then
 * asks for manual entry) — never invents a code.
 */
export async function extractCodeFromImage(uri: string, apiKey: string): Promise<string> {
  // Offline-first: ML Kit reads the label on-device; cloud only if needed.
  const { rawText } = await ocrImageSmart(uri, apiKey);
  const candidates = rawText.match(/[A-Za-z0-9][A-Za-z0-9\-_/]{3,31}/g) || [];
  const scored = candidates
    .map((c) => ({
      c: c.trim(),
      score:
        (/\d/.test(c) ? 2 : 0) +
        (/[-_/]/.test(c) ? 2 : 0) +
        (/^[A-Z0-9\-_/]+$/.test(c) ? 2 : 0) +
        (c.length >= 6 && c.length <= 20 ? 1 : 0),
    }))
    .sort((a, b) => b.score - a.score);
  return scored.length && scored[0].score >= 4 ? scored[0].c : '';
}

// ── QR images ──────────────────────────────────────────────────────────────────
export async function qrDataUrl(text: string): Promise<string> {
  return QRCode.toDataURL(text, {
    margin: 1,
    width: 512,
    errorCorrectionLevel: 'M',
    color: { dark: '#0A0A0A', light: '#FFFFFF' },
  });
}

// ── HTML / PDF generation ──────────────────────────────────────────────────────
export function esc(s: string): string {
  return (s || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function printHtmlToPdf(html: string): Promise<string> {
  const res = await Print.printToFileAsync({ html, width: 595, height: 842 });
  return res.uri;
}

export async function printHtml(html: string): Promise<void> {
  await Print.printAsync({ html, width: 595, height: 842 });
  // Some Android printers only accept the file path; callers prefer printHtmlToPdf + share.
}

export interface InvoicePdfOpts {
  upiQr?: string;
  amountWords: string;
  isEstimate?: boolean;
}

export function invoiceHtml(
  shop: ShopSettings, invoice: Invoice, lines: InvoiceLine[], opts: InvoicePdfOpts,
): string {
  // Plain invoice: Amount = Rate × Qty (less any discount share already in
  // line.amount). No tax columns or breakup are printed.
  const lineRows = lines.map((l, i) => `
    <tr>
      <td>${i + 1}</td>
      <td><b>${esc(l.name)}</b><br/><span class="dim">${esc(l.sku)}</span></td>
      <td class="r">${l.qty}</td>
      <td class="r">${inr(l.price)}</td>
      <td class="r"><b>${inr(l.amount)}</b></td>
    </tr>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"/>
  <style>
    *{font-family:Arial,Helvetica,sans-serif;color:#111111}
    body{margin:24px;background:#fff}
    .head{border:1px solid #E7E7E2;border-radius:16px;padding:16px;background:#fff}
    h1{margin:0;font-size:30px;letter-spacing:1px}
    .shop{font-size:12px;margin-top:4px;color:#6F6F6F}
    .meta{display:flex;justify-content:space-between;border:1px solid #E7E7E2;border-radius:16px;margin-top:10px;padding:10px 16px;font-size:12px}
    table{width:100%;border-collapse:collapse;margin-top:16px;font-size:12px}
    th,td{border:1px solid #E7E7E2;padding:7px 8px;text-align:left}
    th{background:#111111;color:#FFFFFF}
    .r{text-align:right}.dim{color:#6F6F6F;font-size:10px}
    .tot{border:1px solid #E7E7E2;border-radius:16px;margin-top:14px;padding:12px 16px;background:#F5F5F3;font-size:13px}
    .tot table{margin:0}.tot td{border:0;padding:2px 0}
    .grand{background:#C8F542;color:#111111;font-weight:bold;font-size:18px;padding:10px 12px;margin-top:8px;border-radius:16px}
    .words{font-size:12px;margin-top:10px;font-style:italic}
    .foot{font-size:11px;color:#6F6F6F;margin-top:18px;border-top:1px solid #E7E7E2;padding-top:8px}
    .qr{margin-top:14px;text-align:center}
    .qr img{width:170px;height:170px;border:1px solid #E7E7E2;border-radius:16px}
  </style></head><body>
  <div class="head"><h1>${esc(shop.shopName || 'HASHMI')}</h1>
    <div class="shop">${esc(shop.address)} ${esc(shop.city)} ${esc(shop.state)} &nbsp; ${esc(shop.phone)}</div></div>
  <div class="meta">
    <div><b>${opts.isEstimate ? 'ESTIMATE' : 'INVOICE'}</b><br/>${esc(invoice.invoiceNo)}</div>
    <div>Date: ${new Date(invoice.createdAt).toLocaleDateString('en-IN')}<br/>Mode: ${esc(invoice.paymentMode || '—')}</div>
    <div>Customer: <b>${esc(invoice.customerName)}</b><br/>${esc(invoice.customerPhone)}</div>
    <div>Status: <b>${esc(invoice.status)}</b><br/>Paid ${inr(invoice.paidAmount)} / ${inr(invoice.total)}</div>
  </div>
  <table><tr><th>#</th><th>Part</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Amount</th></tr>
  ${lineRows}</table>
  <div class="tot"><table>
    <tr><td>Subtotal</td><td class="r">${inr(invoice.subtotal)}</td></tr>
    <tr><td>Discount</td><td class="r">− ${inr(invoice.discount)}</td></tr>
  </table><div class="grand">TOTAL &nbsp; ${inr(invoice.total)}</div>
  <div class="words">Amount in words: ${esc(opts.amountWords)}</div></div>
  ${invoice.total - invoice.paidAmount > 0 && opts.upiQr ? `<div class="qr"><div><b>Scan to pay due ${inr(invoice.total - invoice.paidAmount)} via UPI</b></div><img src="${opts.upiQr}"/></div>` : ''}
  <div style="margin-top:16px;text-align:center"><div style="letter-spacing:3px;font-weight:bold;font-size:13px">${esc(invoice.invoiceNo)}</div><div style="height:38px;margin:4px auto 0;max-width:320px;background:repeating-linear-gradient(90deg,#000 0 2px,#fff 2px 3px,#000 3px 6px,#fff 6px 7px,#000 7px 8px,#fff 8px 11px,#000 11px 14px,#fff 14px 15px,#000 15px 17px,#fff 17px 19px)"></div></div>
  <div class="foot">Thank you for your business. Goods once sold can be returned as per warranty terms.
  ${shop.upiId ? `<br/>UPI: ${esc(shop.upiId)}` : ''}<br/>Generated by Hashmi · Stock. Scan. Sell. Sorted.</div>
  </body></html>`;
}

export interface LabelData { name: string; sku: string; brand: string; price: number; location: string; qr: string }

function barcodeStripes(code: string): string {
  const bars: string[] = [];
  let seed = 7;
  for (let i = 0; i < (code || 'x').length * 3 && i < 42; i++) {
    const ch = (code || 'x')[i % (code || 'x').length] || '0';
    seed = (seed * 31 + ch.charCodeAt(0)) % 997;
    const w = 2 + (seed % 5);
    bars.push(`<i style="display:inline-block;width:${w}px;height:30px;background:#0A0A0A;margin-right:${1 + (seed % 3)}px"></i>`);
  }
  return bars.join('');
}

export function labelsHtml(labels: LabelData[]): string {
  const cells = labels.map((l) => `
    <div class="label">
      <div class="brand">${esc(l.brand || 'HASHMI')}</div>
      <div class="name">${esc(l.name)}</div>
      <div class="sku">${esc(l.sku)}</div>
      <img src="${l.qr}"/>
      <div class="bars">${barcodeStripes(l.sku)}</div>
      <div class="loc">${esc(l.location)}</div>
      <div class="price">${inr(l.price)}</div>
    </div>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"/><style>
    *{font-family:Arial,sans-serif;color:#0A0A0A}
    body{margin:12px}
    .grid{display:flex;flex-wrap:wrap;gap:10px}
    .label{width:230px;border:1px solid #E7E7E2;border-radius:16px;padding:10px;text-align:center;page-break-inside:avoid}
    .brand{font-weight:bold;font-size:11px;letter-spacing:2px;text-transform:uppercase}
    .name{font-weight:bold;font-size:15px;margin-top:2px}
    .sku{font-size:12px;margin:2px 0 6px}
    .label img{width:104px;height:104px}
    .bars{margin:6px 0;min-height:30px}
    .loc{font-size:10px;color:#444}
    .price{font-size:18px;font-weight:bold;background:#C8F542;border:1px solid #111111;border-radius:16px;display:inline-block;padding:2px 10px;margin-top:6px}
  </style></head><body><div class="grid">${cells}</div></body></html>`;
}

export function simpleTableHtml(title: string, subtitle: string, headers: string[], rows: string[][]): string {
  const th = headers.map((h) => `<th>${esc(h)}</th>`).join('');
  const trs = rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('');
  return `<!doctype html><html><head><meta charset="utf-8"/><style>
    *{font-family:Arial,sans-serif;color:#0A0A0A} body{margin:24px}
    .head{border:1px solid #E7E7E2;border-radius:16px;background:#C8F542;padding:14px}
    h1{margin:0;font-size:24px} .sub{font-size:12px;margin-top:4px}
    table{width:100%;border-collapse:collapse;margin-top:14px;font-size:12px}
    th,td{border:1px solid #E7E7E2;padding:6px 8px;text-align:left}
    th{background:#111111;color:#fff}
  </style></head><body>
  <div class="head"><h1>${esc(title)}</h1><div class="sub">${esc(subtitle)}</div></div>
  <table><tr>${th}</tr>${trs}</table></body></html>`;
}

// ── WhatsApp / UPI ────────────────────────────────────────────────────
export function whatsappLink(phone: string, message: string): string {
  const digits = (phone || '').replace(/\D/g, '');
  const intl = digits.length === 10 ? `91${digits}` : digits;
  return `https://wa.me/${intl}?text=${encodeURIComponent(message)}`;
}

export function smsLink(phone: string, message: string): string {
  // Same normalisation as WhatsApp (10-digit Indian mobile -> +91), unencoded
  // '+' kept for tel/SMS URIs. Body always URL-encoded.
  const raw = (phone || '').trim();
  const digits = raw.replace(/\D/g, '');
  let intl = digits;
  if (digits.length === 10) intl = `91${digits}`;
  const prefix = intl.startsWith('+') ? '' : '+';
  return `sms:${prefix}${intl.replace(/^\+/, '')}?body=${encodeURIComponent(message)}`;
}

export async function openSms(phone: string, message: string): Promise<boolean> {
  const digits = (phone || '').replace(/\D/g, '');
  if (digits.length < 10) return false;
  try {
    const link = smsLink(phone, message);
    const can = await Linking.canOpenURL(link).catch(() => false);
    if (!can) return false;
    await Linking.openURL(link);
    return true;
  } catch {
    return false;
  }
}

export async function openWhatsApp(phone: string, message: string): Promise<boolean> {
  const digits = (phone || '').replace(/\D/g, '');
  if (digits.length < 10) return false;
  try {
    await Linking.openURL(whatsappLink(phone, message));
    return true;
  } catch {
    return false;
  }
}

export function upiPayLink(upiId: string, amount: number, note: string): string {
  const p = new URLSearchParams({
    pa: upiId || '',
    pn: 'Hashmi',
    am: amount.toFixed(2),
    cu: 'INR',
    tn: note || 'Hashmi payment',
  });
  return `upi://pay?${p.toString()}`;
}

export async function openUpi(upiId: string, amount: number, note: string): Promise<boolean> {
  if (!upiId.trim()) return false;
  try {
    await Linking.openURL(upiPayLink(upiId, amount, note));
    return true;
  } catch {
    return false;
  }
}

// Location path text for labels / sharing.
export function itemLocationText(item: Item): string {
  return locationPath(item) || 'Location not set';
}

export { parseCsv };
