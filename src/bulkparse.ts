// ── Bulk-import parsers (PURE — no React Native imports) ─────────────────────
// CSV (quote-aware, delimiter sniffing, header detection), XLSX (real reader:
// ZIP central-directory + deflate via pako + workbook/sharedStrings/sheet XML),
// PDF (best-effort embedded-text line extraction via FlateDecode inflation).
// Nothing here invents rows: unparseable inputs raise honest errors, and the
// import screen shows every extracted row for human fixing before any save.

import { inflateRaw, inflate } from 'pako';

export type BulkTargetField =
  | 'code' | 'oem' | 'sku' | 'name' | 'brand' | 'category'
  | 'fitment' | 'price' | 'mrp' | 'qty' | 'imageUrl';

export const BULK_FIELDS: Array<{ key: BulkTargetField; label: string; requiredHint?: string }> = [
  { key: 'name', label: 'Part name', requiredHint: 'required' },
  { key: 'code', label: 'Barcode / GTIN' },
  { key: 'oem', label: 'OEM / part no.' },
  { key: 'sku', label: 'SKU' },
  { key: 'brand', label: 'Brand' },
  { key: 'category', label: 'Category' },
  { key: 'fitment', label: 'Fitment (cars)' },
  { key: 'price', label: 'Selling price ₹' },
  { key: 'mrp', label: 'MRP ₹' },
  { key: 'qty', label: 'Qty (stock IN)' },
  { key: 'imageUrl', label: 'Image URL' },
];

export interface BulkTable {
  headers: string[];
  rows: string[][];
  hasHeader: boolean;
  note?: string;
}

export const BULK_ROW_CAP = 5000;

/** A9: hard cap on ACTUAL inflated output per ZIP/XLSX entry and per PDF
 *  stream. Declared sizes in a file can lie (a small .xlsx header promising
 *  1 KB that actually inflates to gigabytes), so the check runs on the real
 *  inflated bytes before anything downstream touches them. 32 MB is far
 *  above any real catalogue sheet/stream. */
export const ZIP_ENTRY_CAP_BYTES = 32 * 1024 * 1024;

// ── CSV ───────────────────────────────────────────────────────────────────────

function splitCsvRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let i = 0;
  const pushCell = () => { row.push(cell); cell = ''; };
  const pushRow = () => { pushCell(); rows.push(row); row = []; };
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      cell += ch; i++; continue;
    }
    if (ch === '"' && cell.trim() === '') { inQuotes = true; cell = ''; i++; continue; }
    if (ch === delimiter) { pushCell(); i++; continue; }
    if (ch === '\r') { i++; continue; }
    if (ch === '\n') { pushRow(); i++; continue; }
    cell += ch; i++;
  }
  if (cell.length || row.length) pushRow();
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

function sniffDelimiter(text: string): string {
  const sample = text.split(/\r?\n/).slice(0, 8).join('\n');
  const candidates = [',', ';', '\t', '|'];
  let best = ',';
  let bestScore = -1;
  for (const d of candidates) {
    // count delimiters outside quotes in the sample
    let inQ = false;
    let count = 0;
    for (const ch of sample) {
      if (ch === '"') inQ = !inQ;
      else if (ch === d && !inQ) count++;
    }
    // prefer consistent counts: reward total, cap reward per line roughly via rows count
    if (count > bestScore) { bestScore = count; best = d; }
  }
  return best;
}

const HEADER_SYNONYMS: Record<BulkTargetField, string[]> = {
  code: ['code', 'barcode', 'gtin', 'ean', 'upc', 'product code', 'item code', 'part code', 'article no', 'article number'],
  oem: ['oem', 'oem no', 'oem number', 'oem part', 'oe number', 'oe no', 'original equipment', 'part no', 'part number', 'partnumber', 'part #', 'mpn', 'manufacturer part'],
  sku: ['sku', 'item no', 'item number', 'item code', 'stock code', 'our code', 'ref', 'reference', 'sl no', 'serial no'],
  name: ['name', 'product', 'product name', 'item name', 'part name', 'description', 'item description', 'particulars', 'item', 'product description'],
  brand: ['brand', 'make', 'manufacturer', 'company', 'vendor', 'supplier'],
  category: ['category', 'group', 'type', 'segment', 'department'],
  fitment: ['fitment', 'car', 'cars', 'vehicle', 'model', 'applies to', 'compatibility', 'fits', 'application'],
  price: ['price', 'selling price', 'sale price', 'rate', 'sp', 'selling', 'amount', 'cost price', 'purchase price'],
  mrp: ['mrp', 'list price', 'rrp', 'max retail', 'retail price', 'mrp price'],
  qty: ['qty', 'quantity', 'stock', 'opening', 'opening stock', 'pcs', 'nos', 'balance'],
  imageUrl: ['image', 'image url', 'photo', 'picture', 'img', 'image link'],
};

function headerScore(header: string, field: BulkTargetField): number {
  const h = header.trim().toLowerCase();
  if (!h) return 0;
  for (const syn of HEADER_SYNONYMS[field]) {
    if (h === syn) return 100;
    if (h.startsWith(syn) || syn.startsWith(h)) return 75;
    if (h.includes(syn)) return 55;
  }
  return 0;
}

/** Greedy best-score assignment: each column used by at most one field. */
export function guessColumnMapping(headers: string[]): Record<BulkTargetField, number> {
  const mapping = {} as Record<BulkTargetField, number>;
  (Object.keys(HEADER_SYNONYMS) as BulkTargetField[]).forEach((f) => { mapping[f] = -1; });
  const scored: Array<{ field: BulkTargetField; col: number; score: number }> = [];
  for (const field of Object.keys(HEADER_SYNONYMS) as BulkTargetField[]) {
    headers.forEach((h, col) => {
      const score = headerScore(h, field);
      // 'item code' is a strong CODE header but weak SKU; disambiguate by score order
      if (score > 0) scored.push({ field, col, score });
    });
  }
  scored.sort((a, b) => b.score - a.score);
  const usedCols = new Set<number>();
  for (const s of scored) {
    if (mapping[s.field] === -1 && !usedCols.has(s.col)) {
      mapping[s.field] = s.col;
      usedCols.add(s.col);
    }
  }
  return mapping;
}

function looksLikeHeaderRow(row: string[], nextRow?: string[]): boolean {
  const knownHits = row.filter((c) => (Object.keys(HEADER_SYNONYMS) as BulkTargetField[]).some((f) => headerScore(c, f) >= 55)).length;
  if (knownHits >= 1) return true;
  if (nextRow) {
    const row1Texty = row.filter((c) => c.trim() && !/^-?[\d.,₹$/\s]+$/.test(c)).length;
    const row2HasNumber = nextRow.some((c) => /-?[\d][\d.,]*\d$/.test(c.trim()));
    if (row1Texty >= Math.max(1, Math.ceil(row.length / 2)) && row2HasNumber) return true;
  }
  return false;
}

export function parseCsvText(textIn: string): BulkTable {
  const text = textIn.replace(/^\uFEFF/, '');
  if (!text.trim()) throw new Error('That file is empty — nothing to import.');
  const delimiter = sniffDelimiter(text);
  const allRows = splitCsvRows(text, delimiter);
  if (!allRows.length) throw new Error('No rows could be read from that file.');
  const hasHeader = looksLikeHeaderRow(allRows[0], allRows[1]);
  const width = Math.max(...allRows.map((r) => r.length));
  const rawHeaders = hasHeader ? allRows[0].map((c) => c.trim()) : allRows[0].map((_, i) => `Column ${i + 1}`);
  const seen = new Map<string, number>();
  const headers = rawHeaders.map((h) => {
    const base = h.trim() || 'Column';
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return n > 1 ? `${base} (${n})` : base;
  });
  while (headers.length < width) headers.push(`Column ${headers.length + 1}`);
  const body = (hasHeader ? allRows.slice(1) : allRows).map((r) => {
    const out = r.slice();
    while (out.length < headers.length) out.push('');
    return out;
  });
  return { headers, rows: body, hasHeader };
}

// ── ZIP reader (for XLSX) ─────────────────────────────────────────────────────

function findEocd(bytes: Uint8Array): number {
  const start = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= start; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) return i;
  }
  return -1;
}

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

export function readZipEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  const entries = new Map<string, Uint8Array>();
  const eocd = findEocd(bytes);
  if (eocd < 0) throw new Error('Not a valid ZIP/XLSX file (no end-of-central-directory record).');
  const count = u16(bytes, eocd + 10);
  let offset = u32(bytes, eocd + 16);
  const dec = new TextDecoder('utf-8');
  for (let n = 0; n < count; n++) {
    if (!(bytes[offset] === 0x50 && bytes[offset + 1] === 0x4b && bytes[offset + 2] === 0x01 && bytes[offset + 3] === 0x02)) break;
    const method = u16(bytes, offset + 10);
    const compSize = u32(bytes, offset + 20);
    const uncompSize = u32(bytes, offset + 24); // declared — a hint only, can lie
    const nameLen = u16(bytes, offset + 28);
    const extraLen = u16(bytes, offset + 30);
    const commentLen = u16(bytes, offset + 32);
    const localOffset = u32(bytes, offset + 42);
    const name = dec.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    // local header: skip to data
    const lNameLen = u16(bytes, localOffset + 26);
    const lExtraLen = u16(bytes, localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const comp = bytes.subarray(dataStart, dataStart + compSize);
    // A9: skip entries whose DECLARED size already busts the cap, and —
    // because the declaration can lie — enforce the cap again on the ACTUAL
    // inflated output before storing it.
    if (uncompSize <= ZIP_ENTRY_CAP_BYTES) {
      try {
        const out = method === 0 ? new Uint8Array(comp) : method === 8 ? inflateRaw(comp) : null;
        if (out && out.length <= ZIP_ENTRY_CAP_BYTES) entries.set(name, out);
      } catch {
        // skip unreadable entry (encrypted/compressed weirdness) — caller sees what's missing
      }
    }
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

// ── XLSX ──────────────────────────────────────────────────────────────────────

function xmlTagText(xml: string, tag: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${tag}[\\s>]`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const end = xml.indexOf(`</${tag}>`, m.index);
    const seg = end >= 0 ? xml.slice(m.index, end) : xml.slice(m.index);
    const texts = [...seg.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => decodeXmlText(x[1]));
    out.push(texts.join(''));
  }
  return out;
}

function decodeXmlText(s: string): string {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#x([0-9a-fA-F]+);/g, (_, h) => safeCp(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeCp(parseInt(d, 10)))
    .replace(/&amp;/g, '&');
}
function safeCp(n: number): string {
  try { return isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''; } catch { return ''; }
}

function colLettersToIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export interface XlsxSheet extends BulkTable { name: string }

export function parseXlsxSheets(bytes: Uint8Array): XlsxSheet[] {
  const files = readZipEntries(bytes);
  const dec = new TextDecoder('utf-8');
  const workbook = files.get('xl/workbook.xml');
  if (!workbook) throw new Error('That .xlsx has no workbook part — it may be corrupt or not really Excel.');
  const wbXml = dec.decode(workbook);
  const relsXml = files.get('xl/_rels/workbook.xml.rels') ? dec.decode(files.get('xl/_rels/workbook.xml.rels')!) : '';
  const relMap = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /Id="([^"]+)"/.exec(m[0])?.[1];
    const target = /Target="([^"]+)"/.exec(m[0])?.[1];
    if (id && target) relMap.set(id, target);
  }
  const sharedStrings = files.get('xl/sharedStrings.xml')
    ? xmlTagText(dec.decode(files.get('xl/sharedStrings.xml')!), 'si')
    : [];

  const sheets: Array<{ name: string; path: string }> = [];
  for (const m of wbXml.matchAll(/<sheet\b[^>]*>/g)) {
    const name = /name="([^"]*)"/.exec(m[0])?.[1] || 'Sheet';
    const rid = /r:id="([^"]+)"/.exec(m[0])?.[1];
    let target = rid ? relMap.get(rid) : undefined;
    if (!target) continue;
    target = target.replace(/^\//, '');
    if (!target.startsWith('xl/')) target = `xl/${target.replace(/^\.\//, '')}`;
    sheets.push({ name: decodeXmlText(name), path: target });
  }
  if (!sheets.length) {
    // fallback: any xl/worksheets/sheetN.xml present
    for (const key of files.keys()) {
      if (/^xl\/worksheets\/sheet[^/]*\.xml$/.test(key)) sheets.push({ name: key.split('/').pop()?.replace('.xml', '') || 'Sheet', path: key });
    }
  }
  if (!sheets.length) throw new Error('No readable worksheets found in that Excel file.');

  return sheets.map((sheet) => {
    const xmlBytes = files.get(sheet.path);
    if (!xmlBytes) throw new Error(`Worksheet "${sheet.name}" is missing from the file.`);
    const xml = dec.decode(xmlBytes);
    const grid: string[][] = [];
    let maxCol = 0;
    for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: string[] = [];
      for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g)) {
        const attrs = cellMatch[1] || cellMatch[3] || '';
        const inner = cellMatch[2] || '';
        const ref = /r="([A-Z]+)\d+"/.exec(attrs)?.[1] || '';
        const colIdx = ref ? colLettersToIndex(ref) : cells.length;
        const type = /t="([^"]+)"/.exec(attrs)?.[1] || '';
        let value = '';
        if (type === 'inlineStr') {
          value = [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => decodeXmlText(x[1])).join('');
        } else {
          const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner);
          const raw = vMatch ? decodeXmlText(vMatch[1]) : '';
          if (type === 's') {
            const idx = parseInt(raw, 10);
            value = isFinite(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx] : '';
          } else {
            value = raw;
          }
        }
        while (cells.length < colIdx) cells.push('');
        cells[colIdx] = value;
        if (colIdx + 1 > maxCol) maxCol = colIdx + 1;
      }
      grid.push(cells);
    }
    const rows = grid.filter((r) => r.some((c) => c.trim() !== ''));
    if (!rows.length) throw new Error(`Worksheet "${sheet.name}" has no data rows.`);
    // reuse the CSV table shaper
    const hasHeader = looksLikeHeaderRow(rows[0], rows[1]);
    const width = Math.max(maxCol, ...rows.map((r) => r.length));
    const rawHeaders = hasHeader ? rows[0].map((c) => c.trim()) : rows[0].map((_, i) => `Column ${i + 1}`);
    const headers = rawHeaders.slice();
    while (headers.length < width) headers.push(`Column ${headers.length + 1}`);
    const body = (hasHeader ? rows.slice(1) : rows).map((r) => {
      const out = r.slice();
      while (out.length < headers.length) out.push('');
      return out;
    });
    return { name: sheet.name, headers, rows: body, hasHeader, note: 'Excel values are the saved/cached cell values (formulas are not re-calculated).' };
  });
}

// ── PDF text extraction (best-effort, embedded text only) ─────────────────────

function bytesToLatin1(bytes: Uint8Array): string {
  let out = '';
  const CHUNK = 8192;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, Math.min(i + CHUNK, bytes.length)));
  }
  return out;
}

function decodePdfString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[++i];
      if (next === 'n') out += '\n';
      else if (next === 'r') out += '\r';
      else if (next === 't') out += '\t';
      else if (next === 'b') out += '\b';
      else if (next === 'f') out += '\f';
      else if (next === '(' || next === ')' || next === '\\') out += next;
      else if (/[0-7]/.test(next)) {
        let oct = next;
        while (i + 1 < raw.length && oct.length < 3 && /[0-7]/.test(raw[i + 1])) oct += raw[++i];
        out += String.fromCharCode(parseInt(oct, 8) & 0xff);
      } else out += next;
      continue;
    }
    out += ch;
  }
  // UTF-16BE with BOM shows up as ï»¿ + alternating NULs in latin1 space
  if (out.charCodeAt(0) === 0xfe && out.charCodeAt(1) === 0xff) {
    let s = '';
    for (let i = 2; i + 1 < out.length; i += 2) s += String.fromCharCode((out.charCodeAt(i) << 8) | out.charCodeAt(i + 1));
    return s;
  }
  return out;
}

function extractLinesFromContent(content: string): string[] {
  const lines: string[] = [];
  let current = '';
  const flush = (force = false) => {
    const t = current.trim();
    if (t || force) lines.push(t);
    current = '';
  };
  let i = 0;
  const n = content.length;
  while (i < n) {
    const ch = content[i];
    if (ch === '%') { while (i < n && content[i] !== '\n') i++; continue; }
    if (ch === '(') {
      // literal string with nesting + escapes
      let depth = 1;
      let raw = '';
      i++;
      while (i < n && depth > 0) {
        const c = content[i];
        if (c === '\\' && i + 1 < n) { raw += c + content[i + 1]; i += 2; continue; }
        if (c === '(') depth++;
        else if (c === ')') { depth--; if (depth === 0) { i++; break; } }
        raw += c; i++;
      }
      current += decodePdfString(raw);
      continue;
    }
    if (ch === '<' && content[i + 1] !== '<') {
      // hex string (skip inline-image dicts/images roughly by requiring Tj/TJ nearby)
      const end = content.indexOf('>', i);
      if (end > i) {
        const hex = content.slice(i + 1, end).replace(/\s/g, '');
        const after = content.slice(end + 1, end + 8);
        if (/(?:Tj|TJ|')/.test(after) && /^[0-9a-fA-F]*$/.test(hex) && hex.length >= 2) {
          let s = '';
          for (let k = 0; k + 1 < hex.length; k += 2) s += String.fromCharCode(parseInt(hex.slice(k, k + 2), 16));
          current += decodePdfString(s);
        }
        i = end + 1;
        continue;
      }
    }
    if (ch === '[') {
      // array [...] TJ — gather inner strings next iteration naturally by just stepping in;
      // the '(' handler above will append them. Find matching ] to know TJ follows.
      i++;
      continue;
    }
    // operators of interest: T*, Td, TD, ', ", ET
    if (/[A-Za-z'"*]/.test(ch)) {
      let word = '';
      while (i < n && /[A-Za-z'"*]/.test(content[i])) { word += content[i]; i++; }
      if (word === 'T*' || word === 'ET') flush();
      else if (word === 'Td' || word === 'TD') {
        // heuristic: a y-move starts a new visual line when text already buffered
        if (current.trim()) flush();
      } else if (word === "'" || word === '"') flush();
      else if (word === 'TJ') { /* strings already appended */ }
      else if (word === 'Tj') { /* string already appended */ }
      continue;
    }
    i++;
  }
  flush();
  return lines.map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/**
 * Extract text lines from a PDF's embedded content streams (FlateDecode via
 * pako; uncompressed streams read as-is). Scanned/image PDFs have no embedded
 * text and will return [] — the caller must say so honestly.
 */
export function extractPdfTextLines(bytes: Uint8Array): string[] {
  const latin = bytesToLatin1(bytes);
  const lines: string[] = [];
  const streamRe = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = streamRe.exec(latin)) !== null) {
    const start = m.index + m[0].length;
    const end = latin.indexOf('endstream', start);
    if (end < 0) break;
    const dictStart = Math.max(0, latin.lastIndexOf('<<', m.index));
    const dict = latin.slice(dictStart, m.index);
    const rawStream = latin.slice(start, end).replace(/\r?\n$/, '');
    let content = '';
    if (/FlateDecode/.test(dict)) {
      try {
        const compBytes = new Uint8Array(rawStream.length);
        for (let k = 0; k < rawStream.length; k++) compBytes[k] = rawStream.charCodeAt(k) & 0xff;
        const inflated = inflate(compBytes);
        // A9: cap ACTUAL inflated output (a PDF stream can also lie).
        if (inflated.length > ZIP_ENTRY_CAP_BYTES) continue;
        content = bytesToLatin1(inflated);
      } catch {
        continue; // unreadable stream — skip honestly, other streams may work
      }
    } else if (/\/Type\s*\/[A-Za-z]+|BT\b/.test(rawStream) || !/[\x00-\x08\x0e-\x1f]/.test(rawStream.slice(0, 200))) {
      content = rawStream;
    } else {
      continue;
    }
    if (!content) continue;
    for (const line of extractLinesFromContent(content)) lines.push(line);
  }
  return lines;
}

export type PdfSplitMode = 'comma' | 'semicolon' | 'tab' | 'pipe' | 'spaces' | 'whole';

export function splitPdfLine(line: string, mode: PdfSplitMode): string[] {
  switch (mode) {
    case 'comma': return line.split(',').map((s) => s.trim());
    case 'semicolon': return line.split(';').map((s) => s.trim());
    case 'tab': return line.split('\t').map((s) => s.trim());
    case 'pipe': return line.split('|').map((s) => s.trim());
    case 'spaces': return line.split(/\s+/).filter(Boolean);
    default: return [line.trim()];
  }
}
