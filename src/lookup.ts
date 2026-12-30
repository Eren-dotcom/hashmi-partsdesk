// ── Unknown-code details waterfall ───────────────────────────────────────────
// LOCAL MATCH → PAYLOAD PARSE → UPCitemdb / OpenGTIN → WEB SEARCH → (label OCR
// on demand) → MANUAL. Nothing is fabricated: every candidate field comes from
// the named source and is shown for review before anything is saved. Results
// are cached per normalized code; offline network steps are queued in the
// settings KV and retried on reconnect (store NetInfo hook) or manually.

import { findCatalogByAnyCode, findItemsByCodeAll, getItem, getItemByCode, getLocationSuggestion, getSetting, getShopSettings, searchItemsSimple, setSetting, upsertCatalogEntry, type CatalogEntry } from './db';
import { isOnline, ocrImageSmart, pickPhoto } from './services';
import { splitCodeTokens } from './format';
import { getCatalogueStatus, lookupCatalogueToken } from './catalogue';
import { dedupeLookupCandidates, generateSku, type CatalogueFilterInput } from './semantic';
import { DEFAULT_BRANDS } from './constants';
import type { Item } from './types';

export interface LookupCandidate {
  id: string;
  source: string;
  sourceDetail?: string;
  name?: string;
  brand?: string;
  category?: string;
  fitment?: string;
  oem?: string;
  sku?: string;
  gtin?: string;
  batch?: string;
  expiry?: string;
  serial?: string;
  sscc?: string;
  orderNo?: string;
  price?: number;
  mrp?: number;
  hsn?: string;
  unit?: string;
  subCategory?: string;
  make?: string;
  model?: string;
  year?: string;
  /** Suggested storage spot (editable in review): existing item's location
   *  or the shop's last-used one; reason explains it (labelled a suggestion). */
  warehouse?: string; rack?: string; shelf?: string; bin?: string;
  locationReason?: string;
  imageUrl?: string;
  confidence: 'High' | 'Medium' | 'Low';
  confidenceReason: string;
}

export type StepKey = 'local' | 'catalogue' | 'catalog' | 'cache' | 'payload' | 'openfoodfacts' | 'upcitemdb' | 'opengtin' | 'web';
export type StepStatus = 'pending' | 'running' | 'found' | 'notfound' | 'error' | 'offline' | 'skipped';
export interface LookupStepResult { step: StepKey; status: StepStatus; detail?: string }

export interface ParsedPayload {
  name?: string; brand?: string; oem?: string; sku?: string; price?: number;
  category?: string; fitment?: string; imageUrl?: string;
  gtin?: string; batch?: string; expiry?: string; serial?: string;
  sscc?: string; orderNo?: string; qty?: number;
  kind: 'json' | 'url' | 'kv' | 'gs1' | 'plain';
  unknownAiCount?: number;
}

export interface LookupOutcome {
  code: string;
  normalized: string;
  localItem?: Item;
  localVia?: 'mapping' | 'exact' | 'normalized';
  /** A12: set when MORE THAN ONE inventory part shares the scanned code.
   *  The screen must let the user pick instead of silently opening the
   *  first twin (localItem still holds the first match for compatibility). */
  localSiblings?: Item[];
  parsed: ParsedPayload;
  candidates: LookupCandidate[];
  steps: LookupStepResult[];
  fromCache?: boolean;
  cachedAt?: number;
}

export interface LookupDraft {
  name?: string; brand?: string; category?: string; fitment?: string;
  oem?: string; sku?: string; barcode?: string; price?: number; mrp?: number; imageUrl?: string; notes?: string;
  // Complete-autofill extensions (honest: only set when a source has them).
  hsn?: string; unit?: string; subCategory?: string;
  make?: string; model?: string; year?: string;
  warehouse?: string; rack?: string; shelf?: string; bin?: string;
  locationReason?: string;
  qty?: number;
}

const CACHE_KEY = 'lookup_cache_v1';
const MAP_KEY = 'code_part_map_v1';
const QUEUE_KEY = 'lookup_queue_v1';
const FETCH_TIMEOUT_MS = 8000;

// ── Free barcode APIs — configured in the app, NO user key needed ────────────
// Verified against vendor docs (Dec 2026; see PHONE-FIXES report for the full
// terms/limits table with sources). Order in the waterfall is deliberate:
//   1 · Open Products Facts — COMPLETELY FREE, keyless, no sign-up.
//       GET https://world.openfoodfacts.org/api/v2/product/<gtin>?product_type=all
//       Limit ~15 product reads/min per IP (server answers 503 on excess).
//       Data is ODbL community data — attribution shown in Review; verify
//       every field before saving (auto parts are sparse here — honest fallback).
//   2 · UPCitemdb FREE PLAN — no sign-up, no key.
//       GET https://api.upcitemdb.com/prod/trial/lookup?upc=<gtin>
//       (The `/prod/trial/` path name is historical: UPCitemdb's own plan docs
//       describe this endpoint as the FREE plan.) Limits: 100 combined
//       requests/day per IP, burst 6 lookups/min, sustainable 1 per 10s;
//       HTTP 429 + X-RateLimit-* headers when exceeded. The PAID /prod/v1
//       keyed endpoint is deliberately NOT used. If the free plan is ever
//       withdrawn, this step degrades to an honest error — offline catalogue
//       and cache keep working and nothing crashes.
//
// v1.2.8 — SOURCE CONSOLIDATION (owner instruction F/F2/F3): only sources that
// were LIVE-VERIFIED from the build machine on 2026-12-30 are kept. Removed:
//   * DuckDuckGo Instant Answer — answered HTTP 200 but returned an EMPTY
//     Abstract for real part codes (`55810-63J00`); it is a summary API, not a
//     part database, so it only ever produced noise. The DuckDuckGo browser
//     link-out was removed with it.
//   * OpenGTINDB public test id — answered HTTP 200 with `error=5` (the public
//     test query id is no longer accepted; a paid id is required). Non-working
//     for us ⇒ removed rather than shipped as a step that always fails.
// Evidence for every remaining source is stored in FREE_BARCODE_APIS below and
// asserted by tests/config-audit.cjs, so the app can never claim a source it
// cannot actually reach.
// Every online result is cached locally (see setCachedCandidates) and the
// client paces itself below each free limit (see respectFreeApiRate).
export const BARCODE_SOURCES_VERIFIED_AT = '2026-12-30';

export const FREE_BARCODE_APIS = {
  openFoodFacts: {
    name: 'Open Products Facts',
    endpoint: 'https://world.openfoodfacts.org/api/v2/product/',
    keyRequired: false,
    limit: 'Completely free, keyless — ~15 reads/min per IP (ODbL data)',
    verifiedAt: BARCODE_SOURCES_VERIFIED_AT,
    verifiedStatus: 200,
    verifiedEvidence: 'GET 5449000000996.json → HTTP 200 {"status":1,"product":{"product_name":"Coca-Cola Original","brands":"COCA-COLA SERVICES SA/NV","quantity":"330 ml"}}',
    verifiedInMs: 445,
  },
  upcItemDb: {
    name: 'UPCitemdb free plan',
    endpoint: 'https://api.upcitemdb.com/prod/trial/lookup',
    keyRequired: false,
    limit: 'Free plan, no key — 100 requests/day per IP, burst 6/min, sustainable 1 per 10s',
    verifiedAt: BARCODE_SOURCES_VERIFIED_AT,
    verifiedStatus: 200,
    verifiedEvidence: 'GET ?upc=012345678905 → HTTP 200 {"code":"OK","total":1,"items":[{"ean":"0012345678905","title":"…"}]}',
    verifiedInMs: 318,
  },
} as const;

/** Sources that were REMOVED because they did not work (kept as documentation). */
export const REMOVED_BARCODE_SOURCES = [
  {
    name: 'DuckDuckGo Instant Answer',
    endpoint: 'https://api.duckduckgo.com/',
    removedBecause: 'HTTP 200 but returned an empty Abstract for real part codes — a summary API, not a part database (only produced noise).',
    evidence: 'GET ?q=55810-63J00&format=json → 200 {"Abstract":"","Heading":"","RelatedTopics":[]}',
  },
  {
    name: 'OpenGTINDB public test id',
    endpoint: 'https://opengtindb.org/?ean=…&cmd=query&queryid=400000000',
    removedBecause: 'HTTP 200 with body `error=5` — the public test query id is rejected; a paid id is required. Every lookup failed.',
    evidence: 'GET ?ean=4000000000000&cmd=query&queryid=400000000 → 200 "error=5" (6.6 s)',
  },
] as const;

/** UPCitemdb free-plan sustainable rate: 1 lookup per 10 seconds. */
export const UPCITEMDB_MIN_GAP_MS = 10_000;
/** Open Products Facts: stay well under ~15 reads/min per IP. */
export const OFF_MIN_GAP_MS = 4_000;

const freeApiLastCall: Record<'off' | 'upc', number> = { off: 0, upc: 0 };
const freeApiDisabledUntil: Record<'off' | 'upc', number> = { off: 0, upc: 0 };

/**
 * Client-side pacing for the free APIs: returns 'limited' when a call now
 * would breach the free limit (or after a 429/503 back-off). Honest callers
 * surface this as a rate-limit error with retry — never a silent skip.
 */
export function respectFreeApiRate(key: 'off' | 'upc', minGapMs: number): 'ok' | 'limited' {
  const now = Date.now();
  if (now < freeApiDisabledUntil[key]) return 'limited';
  if (now - freeApiLastCall[key] < minGapMs) return 'limited';
  freeApiLastCall[key] = now;
  return 'ok';
}

/** Back off after a server-side limit answer (429/503) — callers stay honest. */
export function noteFreeApiRateLimit(key: 'off' | 'upc', backoffMs: number): void {
  freeApiDisabledUntil[key] = Date.now() + backoffMs;
}

/**
 * Test-only: clear the client-side pacing/back-off state.
 * The pacing is real app behaviour (a second lookup inside the free window is
 * refused instead of hammering the API) — suite code clears it between
 * scenarios so each one starts from a "fresh install" position.
 */
export function __resetFreeApiRateForTests(): void {
  freeApiLastCall.off = 0;
  freeApiLastCall.upc = 0;
  freeApiDisabledUntil.off = 0;
  freeApiDisabledUntil.upc = 0;
}


export function normalizeCode(code: string): string {
  return (code || '').trim().toUpperCase().replace(/[\s-]/g, '');
}

function uidLite(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

// ── Settings-backed stores: cache, code->part map, offline queue ─────────────
interface CacheEntry { at: number; candidates: LookupCandidate[] }
async function readJsonSetting<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await getSetting(key, '');
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch { return fallback; }
}

export async function getCachedCandidates(normalized: string): Promise<CacheEntry | null> {
  const all = await readJsonSetting<Record<string, CacheEntry>>(CACHE_KEY, {});
  return all[normalized] || null;
}

export async function setCachedCandidates(normalized: string, candidates: LookupCandidate[]): Promise<void> {
  if (!normalized || !candidates.length) return;
  const all = await readJsonSetting<Record<string, CacheEntry>>(CACHE_KEY, {});
  all[normalized] = { at: Date.now(), candidates };
  const keys = Object.keys(all);
  if (keys.length > 80) {
    keys.sort((a, b2) => (all[b2]?.at || 0) - (all[a]?.at || 0));
    for (const k of keys.slice(80)) delete all[k];
  }
  await setSetting(CACHE_KEY, JSON.stringify(all)).catch(() => undefined);
}

export async function clearLookupCache(): Promise<void> {
  await setSetting(CACHE_KEY, '{}');
}

export async function readCodeMap(): Promise<Record<string, string>> {
  return readJsonSetting<Record<string, string>>(MAP_KEY, {});
}

export async function recordCodeMapping(code: string, itemId: string): Promise<void> {
  const n = normalizeCode(code);
  if (!n || !itemId) return;
  const map = await readCodeMap();
  map[n] = itemId;
  await setSetting(MAP_KEY, JSON.stringify(map)).catch(() => undefined);
}

export async function forgetCodeMapping(code: string): Promise<void> {
  const n = normalizeCode(code);
  const map = await readCodeMap();
  delete map[n];
  await setSetting(MAP_KEY, JSON.stringify(map)).catch(() => undefined);
}

export interface QueuedLookup { code: string; normalized: string; queuedAt: number; attempts: number }

export async function listQueue(): Promise<QueuedLookup[]> {
  const q = await readJsonSetting<QueuedLookup[]>(QUEUE_KEY, []);
  return Array.isArray(q) ? q : [];
}

export async function enqueueCode(code: string): Promise<void> {
  const n = normalizeCode(code);
  if (!n) return;
  const q = await listQueue();
  if (q.some((e) => e.normalized === n)) return;
  q.push({ code: code.trim(), normalized: n, queuedAt: Date.now(), attempts: 0 });
  await setSetting(QUEUE_KEY, JSON.stringify(q.slice(-30))).catch(() => undefined);
}

export async function dequeueLookupCode(code: string): Promise<void> {
  await dequeueCode(normalizeCode(code));
}

async function dequeueCode(normalized: string): Promise<void> {
  const q = (await listQueue()).filter((e) => e.normalized !== normalized);
  await setSetting(QUEUE_KEY, JSON.stringify(q)).catch(() => undefined);
}

// ── Step 1: local match (map → exact → normalized) ────────────────────────────
export async function localMatch(code: string): Promise<{ item: Item; via: 'mapping' | 'exact' | 'normalized' } | null> {
  const target = normalizeCode(code);
  if (!target) return null;
  try {
    const map = await readCodeMap();
    const mappedId = map[target];
    if (mappedId) {
      const item = await getItem(mappedId).catch(() => null);
      if (item) return { item, via: 'mapping' };
    }
  } catch { /* fall through */ }
  const variants = Array.from(new Set([code.trim(), code.trim().toUpperCase(), target]));
  for (const v of variants) {
    if (!v) continue;
    const hit = await getItemByCode(v).catch(() => null);
    if (hit) return { item: hit, via: 'exact' };
  }
  try {
    const pools = await Promise.all([
      searchItemsSimple(code.trim(), 40).catch(() => []),
      searchItemsSimple(target, 40).catch(() => []),
    ]);
    const seen = new Set<string>();
    for (const pool of pools.flat()) {
      if (seen.has(pool.id)) continue;
      seen.add(pool.id);
      const fields = [pool.sku, pool.oem, pool.barcode].map((f) => normalizeCode(f || ''));
      if (fields.includes(target)) return { item: pool, via: 'normalized' };
    }
  } catch { /* fall through */ }
  return null;
}

// ── Step 2: payload parse (JSON / URL / k=v / k:v / GS1 AIs) ──────────────────
const KEYMAP: Record<string, keyof ParsedPayload> = {
  sku: 'sku', code: 'sku', barcode: 'sku', partnumber: 'oem', partno: 'oem', part_no: 'oem',
  oem: 'oem', oemno: 'oem', name: 'name', title: 'name', product: 'name', item: 'name',
  brand: 'brand', manufacturer: 'brand', make: 'brand', price: 'price', mrp: 'price',
  rate: 'price', category: 'category', fitment: 'fitment', car: 'fitment', model: 'fitment',
  vehicle: 'fitment', image: 'imageUrl', imageurl: 'imageUrl', img: 'imageUrl',
  gtin: 'gtin', ean: 'gtin', upc: 'gtin',
};

function applyKeyValue(out: ParsedPayload, rawKey: string, rawVal: string): void {
  const key = rawKey.toLowerCase().replace(/[^a-z0-9]/g, '');
  const val = (rawVal || '').trim();
  if (!val) return;
  const field = KEYMAP[key];
  if (!field) return;
  if (field === 'price') {
    const n = parseFloat(val.replace(/[^0-9.]/g, ''));
    if (isFinite(n) && n > 0) out.price = n;
    return;
  }
  (out as any)[field] = val.slice(0, 300);
}

const GS1_FIXED: Record<string, number> = { '00': 18, '01': 14, '02': 14, '11': 6, '12': 6, '13': 6, '15': 6, '16': 6, '17': 6, '20': 2 };
const GS1_VAR: Record<string, number> = {
  '10': 20, '21': 20, '22': 20, '240': 30, '241': 30, '250': 30, '251': 30,
  '400': 30, '401': 30, '402': 30, '403': 30, '422': 20, '30': 8, '37': 8,
  '310': 6, '311': 6, '312': 6, '313': 6, '314': 6, '315': 6, '316': 6,
};

function gs1Expiry(yymmdd: string): string {
  const m = /^(\d{2})(\d{2})(\d{2})$/.exec(yymmdd);
  if (!m) return yymmdd;
  const [, yy, mm, dd] = m;
  const mo = parseInt(mm, 10); const dy = parseInt(dd, 10);
  if (mo < 1 || mo > 12 || dy < 1 || dy > 31) return yymmdd;
  return `20${yy}-${mm}-${dd}`;
}

function applyGs1(out: ParsedPayload, ai: string, val: string): void {
  switch (ai) {
    case '01': out.gtin = val; break;
    case '00': out.sscc = val; break;
    case '10': out.batch = val; break;
    case '17': out.expiry = gs1Expiry(val); break;
    case '21': out.serial = val; break;
    case '240': if (!out.oem) out.oem = val; break;
    case '241': if (!out.sku) out.sku = val; break;
    case '400': case '401': out.orderNo = val; break;
    case '30': { const n = parseInt(val, 10); if (isFinite(n) && n > 0) out.qty = n; break; }
    default: break;
  }
}

function parseGs1(rawInput: string, out: ParsedPayload): boolean {
  let s = rawInput.trim();
  if (s.startsWith(']')) {
    const idx = s.search(/[\d(]/);
    if (idx < 0) return false;
    s = s.slice(idx);
  }
  let matched = false;
  try {
    if (s.includes('(')) {
      let i = 0;
      while (i < s.length) {
        const open = s.indexOf('(', i);
        if (open < 0) break;
        const close = s.indexOf(')', open);
        if (close < 0) break;
        const ai = s.slice(open + 1, close).trim();
        let pos = close + 1;
        const fixed = GS1_FIXED[ai];
        const varMax = GS1_VAR[ai];
        if (fixed) {
          applyGs1(out, ai, s.slice(pos, pos + fixed));
          matched = true;
          pos += fixed;
        } else if (varMax) {
          let end = pos;
          const maxEnd = Math.min(s.length, pos + varMax);
          while (end < maxEnd && s[end] !== '(' && s[end] !== '\x1d') end++;
          applyGs1(out, ai, s.slice(pos, end));
          matched = true;
          pos = end;
        } else {
          out.unknownAiCount = (out.unknownAiCount || 0) + 1;
          matched = true;
          // Skip an unknown variable element: stop at the next '(' (best effort).
          let end = pos;
          while (end < s.length && s[end] !== '(' && s[end] !== '\x1d') end++;
          pos = end;
        }
        i = pos;
      }
      return matched;
    }
    // Plain GS1 element string (no parentheses): fixed AIs + known variables.
    let i = 0;
    while (i < s.length - 1) {
      const two = s.slice(i, i + 2);
      const three = s.slice(i, i + 3);
      const ai = GS1_VAR[three] || GS1_FIXED[three] ? three : two;
      if (GS1_FIXED[ai]) {
        const len = GS1_FIXED[ai];
        applyGs1(out, ai, s.slice(i + ai.length, i + ai.length + len));
        matched = true;
        i += ai.length + len;
      } else if (GS1_VAR[ai]) {
        // Variable numeric/text element: read until a known fixed AI plausibly starts.
        let end = i + ai.length;
        const limit = Math.min(s.length, end + GS1_VAR[ai]);
        while (end < limit) {
          const nxt2 = s.slice(end, end + 2);
          const nxt3 = s.slice(end, end + 3);
          if (GS1_FIXED[nxt2] || GS1_FIXED[nxt3] || GS1_VAR[nxt3]) break;
          end++;
        }
        applyGs1(out, ai, s.slice(i + ai.length, end));
        matched = true;
        i = end;
      } else {
        break;
      }
    }
    return matched;
  } catch {
    return matched;
  }
}

export function parsePayload(rawInput: string): ParsedPayload {
  const raw = (rawInput || '').trim();
  const out: ParsedPayload = { kind: 'plain' };
  if (!raw) return out;
  // JSON payload
  if (raw.startsWith('{') || raw.startsWith('[')) {
    try {
      const j = JSON.parse(raw);
      const obj = Array.isArray(j) ? j[0] : j;
      if (obj && typeof obj === 'object') {
        out.kind = 'json';
        for (const [k, v] of Object.entries(obj)) {
          if (typeof v === 'string' || typeof v === 'number') applyKeyValue(out, k, String(v));
        }
        return out;
      }
    } catch { /* fall through to other parsers */ }
  }
  // URL payload
  try {
    const u = new URL(raw);
    out.kind = 'url';
    u.searchParams.forEach((v, k) => applyKeyValue(out, k, v));
    if (!out.sku) {
      const last = u.pathname.split('/').filter(Boolean).pop();
      if (last && /[A-Za-z0-9-]/.test(last) && last.length >= 3) out.sku = decodeURIComponent(last);
    }
    if (out.sku || out.name || out.gtin) return out;
  } catch { /* not a URL */ }
  // GS1 (parenthesized or plain element string)
  const gs1Out: ParsedPayload = { kind: 'gs1' };
  if (parseGs1(raw, gs1Out) && (gs1Out.gtin || gs1Out.batch || gs1Out.serial || gs1Out.sscc)) {
    Object.assign(out, gs1Out);
    out.kind = 'gs1';
  }
  // key=value / key:value pairs
  try {
    const pairs = raw.matchAll(/([A-Za-z][A-Za-z0-9_-]*)\s*[:=]\s*([^&;,\s]+)/g);
    let any = false;
    for (const m of pairs) {
      const before = (out[m[1].toLowerCase().replace(/[^a-z0-9]/g, '') as keyof ParsedPayload] as string) || '';
      applyKeyValue(out, m[1], m[2]);
      if (!before) any = true;
    }
    if (any && out.kind === 'plain') out.kind = 'kv';
  } catch { /* defensive */ }
  // bare GTIN/UPC digits
  if (!out.gtin && /^\d{8,14}$/.test(raw.replace(/[\s-]/g, ''))) {
    out.gtin = raw.replace(/[\s-]/g, '');
    if (out.kind === 'plain') out.kind = 'gs1';
  }
  return out;
}

function candidateFromParsed(code: string, p: ParsedPayload): LookupCandidate | null {
  const hasName = !!(p.name || p.brand);
  const hasId = !!(p.gtin || p.batch || p.serial || p.sscc || p.oem);
  if (!hasName && !hasId && !p.price && !p.imageUrl) return null;
  return {
    id: uidLite(),
    source: 'Scanned code',
    sourceDetail: p.kind === 'json' ? 'QR/JSON payload' : p.kind === 'url' ? 'URL payload' : p.kind === 'gs1' ? 'GS1 barcode' : 'Code payload',
    name: p.name, brand: p.brand, category: p.category, fitment: p.fitment,
    oem: p.oem, sku: p.sku || code, gtin: p.gtin, batch: p.batch, expiry: p.expiry,
    serial: p.serial, sscc: p.sscc, orderNo: p.orderNo, price: p.price, imageUrl: p.imageUrl,
    confidence: hasName ? 'High' : 'Medium',
    confidenceReason: hasName ? 'Details are encoded in the code itself' : 'Code carries identifiers only — name not included',
  };
}

// ── HTTP helpers ──────────────────────────────────────────────────────────────
async function fetchText(url: string, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json, text/xml, */*', ...headers }, signal: ctrl.signal });
    return { status: res.status, text: await res.text() };
  } finally {
    clearTimeout(timer);
  }
}

function isTimeoutErr(e: any): boolean {
  return e?.name === 'AbortError' || /abort|timed?\s*out/i.test(String(e?.message || ''));
}

// ── Step 3a: Open Products Facts (completely free, keyless) ──────────────────
// GET <endpoint><gtin>?product_type=all — no key, no sign-up. Reads are
// limited to ~15/min per IP (503 on excess); we pace at 1 per 4s client-side
// and back off on 503. Community data (ODbL): a named hit is a suggestion for
// Review, never an auto-save.
async function stepOpenFoodFacts(gtin: string): Promise<{ candidate: LookupCandidate | null; status: 'found' | 'notfound' | 'error'; detail: string }> {
  if (respectFreeApiRate('off', OFF_MIN_GAP_MS) === 'limited') {
    return { candidate: null, status: 'error', detail: `Open Products Facts: free-API pace limit — retry in a few seconds (offline catalogue/cache already tried first)` };
  }
  const url = `${FREE_BARCODE_APIS.openFoodFacts.endpoint}${encodeURIComponent(gtin)}?product_type=all`;
  try {
    const { status, text } = await fetchText(url, { 'User-Agent': 'HashmiInventory/1.3.1 (offline-first barcode lookup) product-type=all' });
    if (status === 503) {
      noteFreeApiRateLimit('off', 60_000);
      return { candidate: null, status: 'error', detail: 'Open Products Facts: free-API rate limit reached — will retry later; offline results still work' };
    }
    let j: any = null;
    try { j = JSON.parse(text); } catch { /* non-JSON error page */ }
    const prod = j?.product;
    const name = String(prod?.product_name_en || prod?.product_name || prod?.generic_name_en || prod?.generic_name || '').trim();
    if (status === 200 && j?.status === 1 && prod && name) {
      const brands = String(prod.brands || '').split(',').map((b: string) => b.trim()).filter(Boolean);
      return {
        candidate: {
          id: uidLite(),
          source: 'Open Products Facts',
          sourceDetail: 'Open Products Facts (ODbL) · openfoodfacts.org',
          name: name.slice(0, 160),
          brand: brands[0] || undefined,
          sku: gtin,
          gtin: String(prod.code || gtin),
          imageUrl: prod.image_url ? String(prod.image_url) : undefined,
          confidence: 'Medium',
          confidenceReason: 'Exact GTIN match in Open Products Facts (free, keyless) — community data, verify every field in Review',
        },
        status: 'found',
        detail: 'Found in Open Products Facts (free)',
      };
    }
    if (status === 404 || j?.status === 0) {
      return { candidate: null, status: 'notfound', detail: 'No match in Open Products Facts' };
    }
    return { candidate: null, status: 'error', detail: `Open Products Facts: unexpected response (HTTP ${status})` };
  } catch (e: any) {
    if (isTimeoutErr(e)) return { candidate: null, status: 'error', detail: `Open Products Facts: timed out after ${FETCH_TIMEOUT_MS / 1000}s` };
    return { candidate: null, status: 'error', detail: `Open Products Facts: ${e?.message || 'network error'}` };
  }
}

// ── Step 3b: UPCitemdb free plan (keyless) ────────────────────────────────────
// GET https://api.upcitemdb.com/prod/trial/lookup?upc=<code> — the FREE plan
// endpoint (no sign-up, no key; see FREE_BARCODE_APIS). 404 = no match,
// 429 = free-plan limit reached. The paid keyed endpoint is never used.
async function stepUpcItemDb(codeOrGtin: string): Promise<{ candidate: LookupCandidate | null; status: 'found' | 'notfound' | 'error'; detail: string }> {
  // Free plan, keyless (see FREE_BARCODE_APIS). Paced at 1 call / 10s
  // client-side; a server 429 backs this source off instead of hammering it.
  if (respectFreeApiRate('upc', UPCITEMDB_MIN_GAP_MS) === 'limited') {
    return { candidate: null, status: 'error', detail: 'UPCitemdb free plan: pace limit (1 lookup/10s) — retry shortly; offline catalogue/cache were already tried first' };
  }
  try {
    const { status, text } = await fetchText(`${FREE_BARCODE_APIS.upcItemDb.endpoint}?upc=${encodeURIComponent(codeOrGtin)}`);
    if (status === 429) {
      noteFreeApiRateLimit('upc', UPCITEMDB_MIN_GAP_MS * 6);
      return { candidate: null, status: 'error', detail: 'UPCitemdb free plan: daily/burst limit reached (100/day per IP) — other sources tried; cached and offline results still work' };
    }
    let j: any = null;
    try { j = JSON.parse(text); } catch { /* non-JSON error page */ }
    const item = j?.items?.[0];
    if (status === 200 && item && (item.title || item.ean || item.upc)) {
      const priceRaw = item.lowest_record_price ?? item.lowest_recorded_price ?? item.highest_record_price;
      const price = parseFloat(String(priceRaw ?? ''));
      return {
        candidate: {
          id: uidLite(),
          source: 'UPCitemdb',
          sourceDetail: 'upcitemdb.com',
          name: String(item.title || '').slice(0, 160) || undefined,
          brand: String(item.brand || '') || undefined,
          category: String(item.category || '') || undefined,
          oem: String(item.model || '') || undefined,
          sku: codeOrGtin,
          gtin: String(item.gtin || item.ean || item.upc || codeOrGtin),
          price: isFinite(price) && price > 0 ? Math.round(price * 100) / 100 : undefined,
          imageUrl: Array.isArray(item.images) && item.images[0] ? String(item.images[0]) : undefined,
          confidence: 'High',
          confidenceReason: 'Exact GTIN/UPC match in UPCitemdb',
        },
        status: 'found',
        detail: 'Found in UPCitemdb',
      };
    }
    if (status === 404 || j?.code === 'NOT_FOUND' || j?.code === 'NOTFOUND') {
      return { candidate: null, status: 'notfound', detail: 'No match in UPCitemdb database' };
    }
    if (status === 401 || status === 403) {
      // No key is sent, so this means the free endpoint changed/was withdrawn.
      // Degrade honestly — never crash, never pretend a paid key is needed.
      noteFreeApiRateLimit('upc', UPCITEMDB_MIN_GAP_MS * 6);
      return { candidate: null, status: 'error', detail: 'UPCitemdb free plan endpoint no longer accepts keyless calls — offline/catalogue results still work' };
    }
    return { candidate: null, status: 'error', detail: `UPCitemdb: unexpected response (HTTP ${status})` };
  } catch (e: any) {
    if (isTimeoutErr(e)) return { candidate: null, status: 'error', detail: `UPCitemdb: timed out after ${FETCH_TIMEOUT_MS / 1000}s` };
    return { candidate: null, status: 'error', detail: `UPCitemdb: ${e?.message || 'network error'}` };
  }
}

// ── Step 3: manual browser link-outs (no API, nothing scraped) ───────────────
// v1.2.8: the keyless "web search" API step is gone (DuckDuckGo returned empty
// abstracts for real part codes; OpenGTINDB's public test id now answers
// `error=5`). What remains is honest and user-triggered: the shop opens a normal
// browser search with the quoted code and types the confirmed fields into
// Review. Nothing is claimed until the owner saves it.
export function searchLinks(code: string): Array<{ label: string; url: string }> {
  const q = encodeURIComponent(`"${code}" OEM spare part`);
  return [
    { label: 'Google', url: `https://www.google.com/search?q=${q}` },
    { label: 'Bing', url: `https://www.bing.com/search?q=${q}` },
  ];
}

/** Honest label for the manual step in the lookup timeline. */
export const MANUAL_SEARCH_LABEL = 'Web links (browser, manual)';

// ── Step 5: label-photo OCR (on demand, never auto-saved) ─────────────────────
export function extractFromOcrText(rawText: string, code: string): Partial<LookupCandidate> {
  const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const joined = lines.join(' ');
  const out: Partial<LookupCandidate> = {};
  const nameLine = lines.find((l) => l.length >= 4 && /[A-Za-z]/.test(l) && !/^\d+$/.test(l.replace(/[\s-]/g, '')));
  if (nameLine) out.name = nameLine.slice(0, 160);
  const brandHit = DEFAULT_BRANDS.find((b) => joined.toLowerCase().includes(b.toLowerCase()));
  if (brandHit) out.brand = brandHit;
  const tokenRes = [/\b[A-Za-z0-9]{3,}[-_][A-Za-z0-9-_]{2,}\b/g, /\b[A-Z]{2,}\d{3,}[A-Za-z0-9]*\b/g, /\b\d{5,}\b/g];
  const tokens: string[] = [];
  for (const re of tokenRes) {
    for (const m of joined.matchAll(re)) {
      const t = m[0].toUpperCase();
      if (t !== normalizeCode(code) && !tokens.includes(t)) tokens.push(t);
      if (tokens.length >= 3) break;
    }
    if (tokens.length >= 3) break;
  }
  if (tokens.length) out.oem = tokens[0];
  const fitLines = lines.filter((l) =>
    /(petrol|diesel|vdi|vvt|amt|cvt|turbo|\blxi\b|\bvxi\b|\bzxi\b|\bcc\b|(19|20)\d\d\s*[-–]\s*(19|20)\d\d)/i.test(l),
  );
  if (fitLines.length) out.fitment = fitLines.slice(0, 3).join(' · ').slice(0, 200);
  out.sku = code;
  return out;
}

export async function ocrLabelPhoto(source: 'camera' | 'gallery', code: string): Promise<{ candidate: LookupCandidate; rawText: string }> {
  const uri = await pickPhoto(source);
  if (!uri) throw new Error('NO_PHOTO');
  const settings = await getShopSettings().catch(() => null);
  const res = await ocrImageSmart(uri, settings?.ocrApiKey || '');
  const fields = extractFromOcrText(res.rawText || '', code);
  const candidate: LookupCandidate = {
    id: uidLite(),
    source: 'Label OCR',
    sourceDetail: res.sourceLabel || 'OCR',
    ...fields,
    confidence: 'Low',
    confidenceReason: 'Read from a label photo — verify every field before saving',
  };
  return { candidate, rawText: res.rawText || '' };
}

/** Convert a stored catalog entry into a waterfall candidate. */
export function catalogToCandidate(e: CatalogEntry): LookupCandidate {
  const fetched = e.fetchedAt ? new Date(e.fetchedAt).toLocaleDateString('en-IN') : 'date unknown';
  return {
    id: `catalog-${e.id}`,
    source: 'Catalog',
    sourceDetail: e.source || undefined,
    name: e.name || undefined,
    brand: e.brand || undefined,
    category: e.category || undefined,
    fitment: e.fitment || undefined,
    oem: e.oem || undefined,
    sku: e.sku || undefined,
    gtin: e.code || undefined,
    price: e.price > 0 ? e.price : undefined,
    imageUrl: e.imageUrl || undefined,
    confidence: 'High',
    confidenceReason: `From your part catalog (${e.source || 'saved'} · fetched ${fetched}) — can be refreshed from the Catalog screen`,
  };
}

/**
 * Save a waterfall/link/OCR candidate into the catalog cache (Addendum 5 §4).
 * Called when the user explicitly Applies or saves a candidate — never for
 * background fetches. Negative (empty) results are NOT cached: there is
 * nothing honest to store, and the offline queue already retries them.
 */
export async function saveCandidateToCatalog(
  c: LookupCandidate,
  opts?: { fallbackCode?: string; user?: string; imageLocal?: string },
): Promise<void> {
  if (!c.name && !c.sku && !c.oem && !c.gtin) return;
  await upsertCatalogEntry({
    code: c.gtin || c.sku || opts?.fallbackCode || '',
    oem: c.oem || '',
    sku: c.sku || '',
    name: c.name || '',
    brand: c.brand || '',
    category: c.category || '',
    fitment: c.fitment || '',
    imageUrl: c.imageUrl || '',
    imageLocal: opts?.imageLocal || '',
    price: c.price || 0,
    source: `lookup:${c.source}`,
    sourceUrl: c.sourceDetail || '',
    fetchedAt: Date.now(),
  }, opts?.user || 'Owner');
}

// ── The waterfall ─────────────────────────────────────────────────────────────
export interface WaterfallCallbacks {
  onStep?: (step: LookupStepResult) => void;
  isCancelled?: () => boolean;
  /** Shared catalogue filters; the offline-catalogue step respects them. */
  catalogueFilters?: CatalogueFilterInput;
}

export async function runWaterfall(
  codeInput: string,
  opts: { ignoreCache?: boolean } & WaterfallCallbacks = {},
): Promise<LookupOutcome> {
  const rawCode = (codeInput || '').trim();
  // Multi-code scans are searched ONE token at a time (the lookup sheet lets
  // the user switch tokens) — never the raw combined string.
  const code = splitCodeTokens(rawCode)[0]?.token || rawCode;
  const normalized = normalizeCode(code);
  const parsed = parsePayload(code);
  const steps: LookupStepResult[] = [];
  const emit = (step: LookupStepResult) => {
    const idx = steps.findIndex((s) => s.step === step.step);
    if (idx >= 0) steps[idx] = step; else steps.push(step);
    opts.onStep?.(step);
  };
  const cancelled = () => opts.isCancelled?.() === true;
  const base: LookupOutcome = { code, normalized, parsed, candidates: [], steps };

  // 1 · LOCAL MATCH (remembered mapping first, then exact, then normalized)
  emit({ step: 'local', status: 'running' });
  const local = await localMatch(code).catch(() => null);
  if (cancelled()) return { ...base, steps: [...steps] };
  if (local) {
    // A12: several inventory parts can share one code (duplicate SKUs are
    // allowed). Surface ALL matches so the screen can offer a choice —
    // never silently pretend the first twin is THE part. The matched item
    // is always included (a learned code mapping can point at an item
    // whose own sku differs from the scanned code).
    const twins = await findItemsByCodeAll(code).catch(() => [local.item]);
    const all = twins.some((t) => t.id === local.item.id) ? twins : [local.item, ...twins];
    emit({ step: 'local', status: 'found', detail: all.length > 1 ? `${all.length} parts share this code — pick one` : `Found in your inventory (${local.item.name})` });
    return { ...base, steps: [...steps], localItem: local.item, localVia: local.via, ...(all.length > 1 ? { localSiblings: all.slice(0, 6) } : {}) };
  }
  emit({ step: 'local', status: 'notfound', detail: 'Not in your inventory yet' });

  // 1a · OFFLINE CATALOGUE (bundled reference DB, 89k parts — exact OEM /
  // part-number / barcode, fully offline; a hit here wins over every network
  // source and over the smaller shared catalog below)
  emit({ step: 'catalogue', status: 'running' });
  const catHit = await lookupCatalogueToken(code, opts.catalogueFilters).catch(() => null);
  if (cancelled()) return { ...base, steps: [...steps] };
  if (catHit && !catHit.excludedByFilters) {
    const p = catHit.hit.part;
    const catalogueCandidate: LookupCandidate = {
      id: `catalogue-${p.id}`,
      source: 'Offline Catalogue',
      sourceDetail: 'CATALOGUE · OFFLINE',
      name: p.name || undefined,
      brand: p.brand || undefined,
      category: p.category || undefined,
      fitment: p.fitmentText || undefined,
      oem: p.oem || undefined,
      sku: p.partNumber || undefined,
      gtin: p.barcode || undefined,
      price: p.price > 0 ? p.price : undefined,
      mrp: p.mrp > 0 ? p.mrp : undefined,
      hsn: p.hsn || undefined,
      unit: p.unit || undefined,
      subCategory: p.subcategory || p.type || undefined,
      make: p.compat?.[0]?.make || undefined,
      model: p.compat?.[0]?.model || undefined,
      year: p.compat?.[0]?.year || undefined,
      imageUrl: p.imageUrl || undefined,
      confidence: 'High',
      confidenceReason: `Exact ${catHit.hit.matchedOn === 'oem' ? 'OEM' : catHit.hit.matchedOn === 'barcode' ? 'barcode' : 'part number'} match in the bundled offline catalogue (${catHit.count.toLocaleString('en-IN')} parts)`,
    };
    // Location suggestion from inventory (same part stocked / last used) —
    // carried on the candidate so the review form shows it as editable advice.
    const locSugg = await getLocationSuggestion([p.oem, p.partNumber, p.barcode, code], p.name).catch(() => null);
    if (locSugg && locSugg.reason) {
      catalogueCandidate.warehouse = locSugg.warehouse || undefined;
      catalogueCandidate.rack = locSugg.rack || undefined;
      catalogueCandidate.shelf = locSugg.shelf || undefined;
      catalogueCandidate.bin = locSugg.bin || undefined;
      catalogueCandidate.locationReason = locSugg.reason;
    }
    emit({ step: 'catalogue', status: 'found', detail: `Offline catalogue · ${p.name}` });
    const payloadCandidate = candidateFromParsed(code, parsed);
    if (payloadCandidate) {
      emit({ step: 'payload', status: 'found', detail: payloadCandidate.confidenceReason });
    } else {
      emit({ step: 'payload', status: 'notfound', detail: 'No details encoded in the code' });
    }
    emit({ step: 'catalog', status: 'skipped', detail: 'Offline catalogue matched first' });
    emit({ step: 'cache', status: 'skipped', detail: 'Offline catalogue matched first' });
    emit({ step: 'openfoodfacts', status: 'skipped', detail: 'Offline catalogue matched first' });
    emit({ step: 'upcitemdb', status: 'skipped', detail: 'Offline catalogue matched first' });
    emit({ step: 'opengtin', status: 'skipped', detail: 'Offline catalogue matched first' });
    emit({ step: 'web', status: 'skipped', detail: 'Offline catalogue matched first' });
    const merged: LookupCandidate[] = [catalogueCandidate];
    if (payloadCandidate) merged.push(payloadCandidate);
    return { ...base, steps: [...steps], candidates: dedupeLookupCandidates(merged) };
  }
  emit({
    step: 'catalogue',
    status: getCatalogueStatus().stage === 'ready' ? 'notfound' : 'skipped',
    detail: getCatalogueStatus().stage === 'ready'
      ? (catHit?.excludedByFilters
        ? 'Catalogue match excluded by the active catalogue filters — continuing'
        : 'No exact match in offline catalogue')
      : 'Offline catalogue not installed yet — continuing with other sources',
  });

  // 1b · CATALOG (shared knowledge cache — offline; local inventory above wins)
  emit({ step: 'catalog', status: 'running' });
  const catHits = await findCatalogByAnyCode([code, parsed.gtin || '', parsed.oem || '', parsed.sku || '']).catch(() => [] as CatalogEntry[]);
  if (cancelled()) return { ...base, steps: [...steps] };
  if (catHits.length) {
    const entry = catHits[0];
    const catCandidate = catalogToCandidate(entry);
    emit({ step: 'catalog', status: 'found', detail: `Catalog · ${entry.source || 'saved'}${entry.fetchedAt ? ` · fetched ${new Date(entry.fetchedAt).toLocaleDateString('en-IN')}` : ''}` });
    const payloadCandidate = candidateFromParsed(code, parsed);
    if (payloadCandidate) {
      emit({ step: 'payload', status: 'found', detail: payloadCandidate.confidenceReason });
    } else {
      emit({ step: 'payload', status: 'notfound', detail: 'No details encoded in the code' });
    }
    emit({ step: 'cache', status: 'skipped', detail: 'Catalog matched first' });
    emit({ step: 'openfoodfacts', status: 'skipped', detail: 'Catalog already has this code' });
    emit({ step: 'upcitemdb', status: 'skipped', detail: 'Catalog already has this code' });
    emit({ step: 'opengtin', status: 'skipped', detail: 'Catalog already has this code' });
    emit({ step: 'web', status: 'skipped', detail: 'Catalog already has this code' });
    const merged: LookupCandidate[] = [catCandidate];
    if (payloadCandidate) merged.push(payloadCandidate);
    return { ...base, steps: [...steps], candidates: dedupeLookupCandidates(merged) };
  }
  emit({ step: 'catalog', status: 'notfound', detail: 'Not in catalog yet' });

  // CACHE (checked before any network step; local/catalog matches above win)
  if (!opts.ignoreCache) {
    emit({ step: 'cache', status: 'running' });
    const cached = await getCachedCandidates(normalized).catch(() => null);
    if (cached && cached.candidates.length) {
      emit({ step: 'cache', status: 'found', detail: `Cached · ${new Date(cached.at).toLocaleDateString('en-IN')}` });
      emit({ step: 'payload', status: 'skipped', detail: 'Served from cache' });
      emit({ step: 'openfoodfacts', status: 'skipped', detail: 'Served from cache' });
      emit({ step: 'upcitemdb', status: 'skipped', detail: 'Served from cache' });
      emit({ step: 'opengtin', status: 'skipped', detail: 'Served from cache' });
      emit({ step: 'web', status: 'skipped', detail: 'Served from cache' });
      return { ...base, steps: [...steps], candidates: cached.candidates, fromCache: true, cachedAt: cached.at };
    }
    emit({ step: 'cache', status: 'notfound', detail: 'No cached result' });
  } else {
    emit({ step: 'cache', status: 'skipped', detail: 'Refresh requested' });
  }

  const candidates: LookupCandidate[] = [];
  const hasNamed = () => candidates.some((c) => c.name);

  // 2 · PAYLOAD PARSE
  emit({ step: 'payload', status: 'running' });
  const payloadCandidate = candidateFromParsed(code, parsed);
  if (payloadCandidate) {
    candidates.push(payloadCandidate);
    emit({ step: 'payload', status: 'found', detail: payloadCandidate.confidenceReason });
  } else {
    emit({ step: 'payload', status: 'notfound', detail: 'No details encoded in the code' });
  }
  if (cancelled()) return { ...base, steps: [...steps], candidates };

  const online = await isOnline().catch(() => false);
  const gtinOrCode = parsed.gtin || (/^\d{8,14}$/.test(code.replace(/[\s-]/g, '')) ? code.replace(/[\s-]/g, '') : '');

  // 3 · BARCODE APIS
  if (!online) {
    emit({ step: 'openfoodfacts', status: 'offline', detail: 'Offline — queued for retry' });
    emit({ step: 'upcitemdb', status: 'offline', detail: 'Offline — queued for retry' });
    emit({ step: 'opengtin', status: 'offline', detail: 'Offline — queued for retry' });
    emit({ step: 'web', status: 'offline', detail: 'Offline — queued for retry' });
    await enqueueCode(code).catch(() => undefined);
    if (candidates.length) await setCachedCandidates(normalized, candidates).catch(() => undefined);
    return { ...base, steps: [...steps], candidates };
  }

  if (!gtinOrCode) {
    emit({ step: 'openfoodfacts', status: 'skipped', detail: 'No GTIN/UPC in this code' });
    emit({ step: 'upcitemdb', status: 'skipped', detail: 'No GTIN/UPC in this code' });
    emit({ step: 'opengtin', status: 'skipped', detail: 'No GTIN/UPC in this code' });
  } else if (hasNamed()) {
    emit({ step: 'openfoodfacts', status: 'skipped', detail: 'Skipped — the code itself had details' });
    emit({ step: 'upcitemdb', status: 'skipped', detail: 'Skipped — the code itself had details' });
    emit({ step: 'opengtin', status: 'skipped', detail: 'Skipped — the code itself had details' });
  } else {
    // Free-API chain (all keyless, app-configured): Open Products Facts
    // (completely free) → UPCitemdb free plan → OpenGTIN test id. Stops at
    // the first named hit; each source paces itself under its free limit.
    emit({ step: 'openfoodfacts', status: 'running' });
    const off = await stepOpenFoodFacts(gtinOrCode).catch((e: any) => ({ candidate: null, status: 'error' as const, detail: `Open Products Facts: ${e?.message || 'network error'}` }));
    if (cancelled()) return { ...base, steps: [...steps], candidates };
    let freeHit = false;
    if (off.candidate) {
      candidates.push(off.candidate);
      emit({ step: 'openfoodfacts', status: 'found', detail: off.detail });
      freeHit = true;
    } else {
      emit({ step: 'openfoodfacts', status: off.status === 'error' ? 'error' : 'notfound', detail: off.detail });
    }
    if (!freeHit) {
      emit({ step: 'upcitemdb', status: 'running' });
      const upc = await stepUpcItemDb(gtinOrCode).catch((e: any) => ({ candidate: null, status: 'error' as const, detail: `UPCitemdb: ${e?.message || 'network error'}` }));
      if (cancelled()) return { ...base, steps: [...steps], candidates };
      if (upc.candidate) {
        candidates.push(upc.candidate);
        emit({ step: 'upcitemdb', status: 'found', detail: upc.detail });
        freeHit = true;
      } else {
        emit({ step: 'upcitemdb', status: upc.status === 'error' ? 'error' : 'notfound', detail: upc.detail });
      }
    }
    if (!freeHit) {
      // v1.2.8: no third barcode API ships — OpenGTINDB's public test id answers
      // `error=5` (verified 2026-12-30), so it was removed rather than left in
      // the timeline as a step that always fails. The honest answer is "not in
      // the free databases" + the manual browser links below.
      emit({ step: 'opengtin', status: 'skipped', detail: 'No working free source left for this code — use the web links or type it manually' });
    }
  }
  if (cancelled()) return { ...base, steps: [...steps], candidates };

  // 4 · MANUAL WEB LINKS (no API call — the shop decides)
  emit({
    step: 'web',
    status: hasNamed() ? 'skipped' : 'notfound',
    detail: hasNamed()
      ? 'Skipped — already have named details'
      : 'Not in the free databases — open the web links or type it manually (nothing is saved without Review)',
  });

  const deduped = dedupeLookupCandidates(candidates);
  if (deduped.length) await setCachedCandidates(normalized, deduped).catch(() => undefined);
  return { ...base, steps: [...steps], candidates: deduped };
}

/** Retry queued offline lookups (on reconnect / app open / manual retry).
 *  Never creates or overwrites parts — only refreshes the candidate cache. */
export async function processLookupQueue(): Promise<{ resolved: number; remaining: number }> {
  const online = await isOnline().catch(() => false);
  const queue = await listQueue();
  if (!online || !queue.length) return { resolved: 0, remaining: queue.length };
  let resolved = 0;
  for (const entry of queue.slice(0, 8)) {
    const local = await localMatch(entry.code).catch(() => null);
    if (local) { await dequeueCode(entry.normalized).catch(() => undefined); resolved++; continue; }
    const outcome = await runWaterfall(entry.code, {}).catch(() => null);
    if (outcome && (outcome.localItem || outcome.candidates.length)) {
      await dequeueCode(entry.normalized).catch(() => undefined);
      resolved++;
    } else {
      const q = await listQueue();
      const updated = q.map((e) => (e.normalized === entry.normalized ? { ...e, attempts: e.attempts + 1 } : e))
        .filter((e) => !(e.normalized === entry.normalized && e.attempts >= 6));
      await setSetting(QUEUE_KEY, JSON.stringify(updated)).catch(() => undefined);
    }
  }
  const remaining = (await listQueue()).length;
  return { resolved, remaining };
}

/** Best-effort merged draft for the manual form (payload fields win). */
export function buildManualDraft(outcome: LookupOutcome | null, extra?: Partial<LookupCandidate>): LookupDraft {
  const p = outcome?.parsed;
  const firstNamed = outcome?.candidates.find((c) => c.name) || outcome?.candidates[0];
  const notesParts: string[] = [];
  const batch = extra?.batch || p?.batch; const expiry = extra?.expiry || p?.expiry;
  const serial = extra?.serial || p?.serial; const gtin = extra?.gtin || p?.gtin;
  if (batch) notesParts.push(`Batch: ${batch}`);
  if (expiry) notesParts.push(`Expiry: ${expiry}`);
  if (serial) notesParts.push(`Serial: ${serial}`);
  if (gtin) notesParts.push(`GTIN: ${gtin}`);
  return {
    name: extra?.name || p?.name || firstNamed?.name || '',
    brand: extra?.brand || p?.brand || firstNamed?.brand || '',
    category: extra?.category || p?.category || firstNamed?.category || '',
    fitment: extra?.fitment || p?.fitment || firstNamed?.fitment || '',
    oem: extra?.oem || p?.oem || firstNamed?.oem || '',
    sku: extra?.sku || p?.sku || firstNamed?.sku || outcome?.code || '',
    barcode: extra?.gtin || p?.gtin || firstNamed?.gtin || '',
    price: extra?.price ?? p?.price ?? firstNamed?.price,
    mrp: extra?.mrp ?? firstNamed?.mrp,
    hsn: extra?.hsn || firstNamed?.hsn || '',
    unit: extra?.unit || firstNamed?.unit || '',
    subCategory: extra?.subCategory || firstNamed?.subCategory || '',
    make: extra?.make || firstNamed?.make || '',
    model: extra?.model || firstNamed?.model || '',
    year: extra?.year || firstNamed?.year || '',
    imageUrl: extra?.imageUrl || p?.imageUrl || firstNamed?.imageUrl,
    notes: notesParts.join(' · '),
  };
}
