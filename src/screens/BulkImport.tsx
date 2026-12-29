// Bulk import (Addendum 5 §3) — supplier CSV / Excel / PDF lists.
// Pick → parse (real parsers in bulkparse.ts) → column mapping (auto-guessed,
// remappable) → preview with dedupe verdicts → import with progress → summary.
// Dedupe by normalized code/OEM/SKU against catalog + inventory + within the
// file. Re-importing the same file never double-adds stock: rows already in
// inventory are classified duplicate-in-inventory and never re-stock-IN.

import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, F, ModalSheet, NBButton, NBCard, ScreenHeader, Segmented, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { addItem, catalogKeySet, listInventoryKeys, normalizeCatalogKey, upsertCatalogEntry } from '../db';
import { parseLoosePrice } from '../linkparse';
import { pickDocumentFile, readFileBytes, readTextFile } from '../services';
import {
  BULK_FIELDS, BULK_ROW_CAP, extractPdfTextLines, guessColumnMapping, parseCsvText,
  parseXlsxSheets, splitPdfLine,
  type BulkTable, type BulkTargetField, type PdfSplitMode, type XlsxSheet,
} from '../bulkparse';

type Phase = 'pick' | 'mapping' | 'importing' | 'summary';
type RowStatus = 'new' | 'dup-catalog' | 'dup-inventory' | 'dup-file' | 'invalid';

interface RowPreview {
  idx: number;
  name: string; code: string; oem: string; sku: string; brand: string;
  category: string; fitment: string; price?: number; mrp?: number; qty: number; imageUrl: string;
  display: string;
  status: RowStatus;
  reason: string;
  include: boolean;
}

interface Summary { catalogOk: number; inventoryOk: number; skipped: number; failures: string[] }

const STATUS_LABEL: Record<RowStatus, string> = {
  new: 'NEW',
  'dup-catalog': 'IN CATALOG',
  'dup-inventory': 'IN STOCK',
  'dup-file': 'DUP IN FILE',
  invalid: 'INVALID',
};
const STATUS_VARIANT: Record<RowStatus, 'lime' | 'purple' | 'black' | 'red'> = {
  new: 'lime',
  'dup-catalog': 'purple',
  'dup-inventory': 'black',
  'dup-file': 'black',
  invalid: 'red',
};

export function BulkImportScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [phase, setPhase] = useState<Phase>('pick');
  const [pickError, setPickError] = useState('');
  const [busy, setBusy] = useState(false);
  const [fileName, setFileName] = useState('');
  const [table, setTable] = useState<BulkTable | null>(null);
  const [sheets, setSheets] = useState<XlsxSheet[]>([]);
  const [sheetIdx, setSheetIdx] = useState(0);
  const [pdfLines, setPdfLines] = useState<string[]>([]);
  const [pdfMode, setPdfMode] = useState<PdfSplitMode>('comma');
  const [isPdf, setIsPdf] = useState(false);
  const [mapping, setMapping] = useState<Record<BulkTargetField, number>>({} as Record<BulkTargetField, number>);
  const [target, setTarget] = useState<'catalog' | 'both'>('catalog');
  const [dupMode, setDupMode] = useState<'skip' | 'update'>('skip');
  const [catKeys, setCatKeys] = useState<Set<string>>(new Set());
  const [invKeys, setInvKeys] = useState<Set<string>>(new Set());
  const [toggles, setToggles] = useState<Record<number, boolean>>({});
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [summary, setSummary] = useState<Summary>({ catalogOk: 0, inventoryOk: 0, skipped: 0, failures: [] });
  const [pickField, setPickField] = useState<BulkTargetField | null>(null);

  const totalRows = table ? Math.min(table.rows.length, BULK_ROW_CAP) : 0;
  const truncated = table ? table.rows.length > BULK_ROW_CAP : false;

  const previews: RowPreview[] = useMemo(() => {
    if (!table) return [];
    const cell = (row: string[], field: BulkTargetField) => {
      const idx = mapping[field];
      return idx !== undefined && idx >= 0 ? (row[idx] || '').trim() : '';
    };
    const seenFile = new Set<string>();
    const out: RowPreview[] = [];
    for (let i = 0; i < totalRows; i++) {
      const row = table.rows[i];
      const name = cell(row, 'name');
      const code = cell(row, 'code');
      const oem = cell(row, 'oem');
      const sku = cell(row, 'sku');
      const priceRaw = cell(row, 'price');
      const mrpRaw = cell(row, 'mrp');
      const qtyRaw = cell(row, 'qty');
      const price = priceRaw ? parseLoosePrice(priceRaw) : undefined;
      const mrp = mrpRaw ? parseLoosePrice(mrpRaw) : undefined;
      const qtyParsed = qtyRaw ? parseInt(qtyRaw.replace(/[^0-9-]/g, ''), 10) : 0;
      const norms = [code, oem, sku].map(normalizeCatalogKey).filter(Boolean);
      let status: RowStatus;
      let reason = '';
      if (!name) { status = 'invalid'; reason = 'Missing part name'; }
      else if (!norms.length) { status = 'invalid'; reason = 'Missing code / OEM / SKU'; }
      else if (priceRaw && price === undefined) { status = 'invalid'; reason = `Bad price “${priceRaw}”`; }
      else if (mrpRaw && mrp === undefined) { status = 'invalid'; reason = `Bad MRP “${mrpRaw}”`; }
      else if (norms.some((n) => invKeys.has(n))) { status = 'dup-inventory'; reason = 'Already a stock part — catalog can update, stock will NOT be added again'; }
      else if (norms.some((n) => catKeys.has(n))) { status = 'dup-catalog'; reason = dupMode === 'update' ? 'In catalog — will update its fields' : 'In catalog — skipped unless update mode'; }
      else if (norms.some((n) => seenFile.has(n))) { status = 'dup-file'; reason = 'Same code/OEM/SKU appears earlier in this file'; }
      else { status = 'new'; reason = 'New — will import'; }
      norms.forEach((n) => seenFile.add(n));
      const defaultInclude = status === 'new' ? true : status === 'invalid' || status === 'dup-file' ? false : dupMode === 'update';
      out.push({
        idx: i, name, code, oem, sku,
        brand: cell(row, 'brand'), category: cell(row, 'category'), fitment: cell(row, 'fitment'),
        price, mrp, qty: isFinite(qtyParsed) ? qtyParsed : 0, imageUrl: cell(row, 'imageUrl'),
        display: row.map((c) => c.trim()).filter(Boolean).slice(0, 4).join(' · '),
        status, reason, include: toggles[i] !== undefined ? toggles[i] : defaultInclude,
      });
    }
    return out;
  }, [table, mapping, catKeys, invKeys, dupMode, toggles, totalRows]);

  const counts = useMemo(() => {
    const c: Record<RowStatus, number> = { new: 0, 'dup-catalog': 0, 'dup-inventory': 0, 'dup-file': 0, invalid: 0 };
    previews.forEach((p) => { c[p.status]++; });
    return c;
  }, [previews]);

  const enterMapping = useCallback(async (t: BulkTable, name: string) => {
    const [cks, iks] = await Promise.all([
      catalogKeySet().catch(() => new Set<string>()),
      listInventoryKeys().catch(() => new Set<string>()),
    ]);
    setCatKeys(cks);
    setInvKeys(iks);
    setTable(t);
    setFileName(name);
    setMapping(guessColumnMapping(t.headers));
    setToggles({});
    setPhase('mapping');
  }, []);

  const buildPdfTable = useCallback((lines: string[], mode: PdfSplitMode): BulkTable => {
    const rowsAll = lines.map((l) => splitPdfLine(l, mode));
    const first = rowsAll[0] || [];
    const guess = guessColumnMapping(first);
    const hasHeader = Object.values(guess).some((v) => v >= 0);
    const width = Math.max(...rowsAll.map((r) => r.length), 1);
    const headers = (hasHeader ? first : first.map((_, i) => `Column ${i + 1}`)).slice();
    while (headers.length < width) headers.push(`Column ${headers.length + 1}`);
    const body = (hasHeader ? rowsAll.slice(1) : rowsAll).map((r) => {
      const out = r.slice();
      while (out.length < headers.length) out.push('');
      return out;
    });
    return { headers, rows: body, hasHeader, note: 'PDF text lines split by your chosen separator — fix mapping below; scanned/image PDFs have no embedded text.' };
  }, []);

  const pickAndParse = useCallback(async () => {
    setPickError('');
    setBusy(true);
    try {
      const picked = await pickDocumentFile(['text/csv', 'text/plain', 'application/pdf', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel', '*/*']);
      if (!picked) return;
      const name = picked.name.toLowerCase();
      setIsPdf(false);
      if (name.endsWith('.xls') && !name.endsWith('.xlsx')) {
        setPickError('Legacy .xls (old Excel) is not supported. Open it in Excel/Sheets and Save As → .xlsx or CSV, then import again.');
        return;
      }
      if (name.endsWith('.pdf')) {
        const bytes = await readFileBytes(picked.uri);
        const lines = extractPdfTextLines(bytes);
        if (!lines.length) {
          setPickError('No embedded text found in this PDF — it is likely a scanned/image PDF. Hashmi cannot read paper scans; ask the supplier for a text PDF or Excel/CSV list, or import from a link instead.');
          return;
        }
        setPdfLines(lines);
        setIsPdf(true);
        setSheets([]);
        await enterMapping(buildPdfTable(lines, 'comma'), picked.name);
        return;
      }
      if (name.endsWith('.xlsx')) {
        const bytes = await readFileBytes(picked.uri);
        const parsed = parseXlsxSheets(bytes);
        setSheets(parsed);
        setSheetIdx(0);
        await enterMapping(parsed[0], picked.name);
        return;
      }
      // CSV / TSV / TXT fallback
      const text = await readTextFile(picked.uri);
      const t = parseCsvText(text);
      setSheets([]);
      await enterMapping(t, picked.name);
    } catch (e: any) {
      setPickError(e?.message || 'Could not read that file. Try a CSV exported from Excel/Sheets.');
    } finally {
      setBusy(false);
    }
  }, [buildPdfTable, enterMapping]);

  const applyPdfMode = useCallback((mode: PdfSplitMode) => {
    setPdfMode(mode);
    const t = buildPdfTable(pdfLines, mode);
    setTable(t);
    setMapping(guessColumnMapping(t.headers));
    setToggles({});
  }, [pdfLines, buildPdfTable]);

  const applySheet = useCallback((idx: number) => {
    setSheetIdx(idx);
    const t = sheets[idx];
    if (!t) return;
    setTable(t);
    setMapping(guessColumnMapping(t.headers));
    setToggles({});
  }, [sheets]);

  const setFieldMapping = useCallback((field: BulkTargetField, col: number) => {
    setMapping((prev) => {
      const next = { ...prev };
      (Object.keys(next) as BulkTargetField[]).forEach((f) => { if (next[f] === col && col >= 0) next[f] = -1; });
      next[field] = col;
      return next;
    });
    setToggles({});
  }, []);

  const runImport = useCallback(async () => {
    const runnable = previews.filter((p) => p.include && p.status !== 'invalid');
    if (!runnable.length) {
      Alert.alert('Nothing to import', 'Every row is invalid, duplicate-in-file, or toggled off. Fix the column mapping or tap rows to include them.');
      return;
    }
    setPhase('importing');
    setProgress({ done: 0, total: previews.length });
    const failures: string[] = [];
    let catalogOk = 0;
    let inventoryOk = 0;
    let skipped = 0;
    const user = store.user?.name || 'Owner';
    for (let i = 0; i < previews.length; i++) {
      const p = previews[i];
      if (!p.include || p.status === 'invalid') { skipped++; }
      else {
        try {
          const processCatalog = p.status === 'new' || dupMode === 'update';
          if (processCatalog) {
            await upsertCatalogEntry({
              code: p.code || p.sku || p.oem, oem: p.oem, sku: p.sku, name: p.name,
              brand: p.brand, category: p.category, fitment: p.fitment,
              imageUrl: p.imageUrl, price: p.price || p.mrp || 0,
              source: 'bulk-import', sourceUrl: fileName, fetchedAt: Date.now(),
            }, user);
            catalogOk++;
          } else {
            skipped++;
          }
          if (target === 'both' && p.status === 'new') {
            await addItem({
              name: p.name,
              sku: p.sku || p.code || p.oem,
              oem: p.oem, barcode: p.code || p.sku,
              brand: p.brand, category: p.category, carFitment: p.fitment,
              purchasePrice: 0, sellingPrice: p.price || 0, mrp: p.mrp || 0,
              gstRate: 18, hsn: '', warrantyMonths: 0,
              warehouse: 'Main Shop', rack: '', shelf: '', bin: '', minStockLevel: 5,
              photoUri: '', notes: `Bulk import · ${fileName}`,
            }, Math.max(0, p.qty), user);
            inventoryOk++;
          }
        } catch (e: any) {
          failures.push(`Row ${p.idx + 2}: ${p.name || p.display} — ${e?.message || 'failed'}`);
        }
      }
      if (i % 20 === 19) {
        setProgress({ done: i + 1, total: previews.length });
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    setProgress({ done: previews.length, total: previews.length });
    setSummary({ catalogOk, inventoryOk, skipped, failures });
    setPhase('summary');
    store.bump();
    store.toast(`Import done — ${catalogOk} catalog · ${inventoryOk} new parts`);
  }, [previews, dupMode, target, fileName, store]);

  const reset = () => {
    setPhase('pick');
    setTable(null);
    setSheets([]);
    setPdfLines([]);
    setPickError('');
    setToggles({});
    setSummary({ catalogOk: 0, inventoryOk: 0, skipped: 0, failures: [] });
  };

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: 120 }}>
      <ScreenHeader
        title="Bulk import"
        subtitle="Supplier CSV / Excel / PDF list → catalog (+ inventory)"
        onBack={() => store.goBack()}
        badge={<Sticker text={phase === 'pick' ? 'STEP 1' : phase === 'mapping' ? 'PREVIEW' : phase === 'importing' ? 'WORKING' : 'DONE'} variant="lime" />}
      />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        {phase === 'pick' ? (
          <NBCard style={{ gap: 10 }}>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
              Pick a supplier price/stock list. CSV (comma/semicolon/tab/pipe, quoted cells OK),
              Excel .xlsx (first sheet, or pick a sheet), or a text-based PDF (embedded text only —
              scanned PDFs can't be read and Hashmi will say so). Up to {BULK_ROW_CAP} rows.
              Nothing is imported until you confirm the preview.
            </Text>
            <NBButton title="📂 Pick CSV / Excel / PDF file" variant="lime" loading={busy} onPress={() => void pickAndParse()} style={{ minHeight: 54 }} />
            {pickError ? (
              <View style={{ backgroundColor: COLORS.white, borderWidth: 3, borderColor: COLORS.red, borderRadius: 12, padding: 10 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.red }}>{pickError}</Text>
              </View>
            ) : null}
            <NBButton title="🔗 Single product link instead?" variant="white" onPress={() => store.navigate('LinkImport', {})} />
          </NBCard>
        ) : null}

        {(phase === 'mapping' || phase === 'importing') && table ? (
          <>
            <NBCard style={{ gap: 6 }}>
              <Text style={{ fontFamily: F.black, fontSize: 14, color: COLORS.black }} numberOfLines={1}>{fileName}</Text>
              <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
                {table.rows.length} data rows{table.hasHeader ? '' : ' (no header row detected — columns are positional)'}
                {truncated ? ` · showing/importing first ${BULK_ROW_CAP}` : ''}
              </Text>
              {table.note ? <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{table.note}</Text> : null}
              {sheets.length > 1 ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                  {sheets.map((sh, i) => (
                    <Chip key={sh.name} label={`Sheet: ${sh.name}`} selected={i === sheetIdx} onPress={() => applySheet(i)} small />
                  ))}
                </View>
              ) : null}
              {isPdf ? (
                <View style={{ marginTop: 4, gap: 6 }}>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>PDF LINES SPLIT BY</Text>
                  <Segmented
                    options={[
                      { value: 'comma' as PdfSplitMode, label: 'Comma' },
                      { value: 'tab' as PdfSplitMode, label: 'Tab' },
                      { value: 'pipe' as PdfSplitMode, label: 'Pipe' },
                      { value: 'spaces' as PdfSplitMode, label: 'Spaces' },
                      { value: 'whole' as PdfSplitMode, label: 'Whole line' },
                    ]}
                    value={pdfMode}
                    onChange={applyPdfMode}
                  />
                </View>
              ) : null}
            </NBCard>

            <NBCard style={{ gap: 8 }}>
              <Text style={{ fontFamily: F.black, fontSize: 14, color: COLORS.black }}>COLUMN MAPPING</Text>
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                Auto-guessed from headers — tap a field to remap it. Name + at least one of Code/OEM/SKU must be mapped.
              </Text>
              {BULK_FIELDS.map((f) => {
                const col = mapping[f.key];
                const label = col !== undefined && col >= 0 ? table.headers[col] : '— Ignore —';
                return (
                  <View key={f.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black, flexShrink: 1, flexBasis: 120 }}>
                      {f.label}{f.requiredHint ? ' *' : ''}
                    </Text>
                    <Pressable
                      onPress={() => setPickField(f.key)}
                      style={{
                        flex: 1, borderWidth: 3, borderColor: COLORS.black, borderRadius: 12, backgroundColor: COLORS.white,
                        paddingHorizontal: 10, paddingVertical: 10, minHeight: 46, justifyContent: 'center',
                        shadowColor: COLORS.black, shadowOffset: { width: 2, height: 2 }, shadowOpacity: 1, elevation: 2,
                      }}
                      accessibilityLabel={`Map ${f.label}`}
                    >
                      <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: col !== undefined && col >= 0 ? COLORS.black : COLORS.muted }} numberOfLines={1}>
                        {label} ▾
                      </Text>
                    </Pressable>
                  </View>
                );
              })}
            </NBCard>

            <NBCard style={{ gap: 8 }}>
              <Text style={{ fontFamily: F.black, fontSize: 14, color: COLORS.black }}>IMPORT TARGET</Text>
              <Segmented
                options={[{ value: 'catalog' as const, label: 'Catalog only' }, { value: 'both' as const, label: 'Catalog + Inventory' }]}
                value={target}
                onChange={setTarget}
              />
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>DUPLICATES (already in catalog/stock)</Text>
              <Segmented
                options={[{ value: 'skip' as const, label: 'Skip duplicates' }, { value: 'update' as const, label: 'Update catalog fields' }]}
                value={dupMode}
                onChange={(v) => { setDupMode(v); setToggles({}); }}
              />
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                {target === 'both'
                  ? 'New rows also become stock parts with a stock-IN of the Qty column (0 = no stock movement). Rows already in stock NEVER get a second stock-IN — re-importing this file is safe.'
                  : 'Catalog only: nothing touches stock. Later scans/searches will surface these parts to add.'}
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                <Sticker text={`NEW: ${counts.new}`} variant="lime" />
                <Sticker text={`IN CATALOG: ${counts['dup-catalog']}`} variant="purple" />
                <Sticker text={`IN STOCK: ${counts['dup-inventory']}`} variant="black" />
                <Sticker text={`DUP IN FILE: ${counts['dup-file']}`} variant="black" />
                <Sticker text={`INVALID: ${counts.invalid}`} variant="red" />
              </View>
            </NBCard>

            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>
              PREVIEW — first {Math.min(50, previews.length)} of {previews.length} rows · tap a row to include/exclude it
            </Text>
            {previews.slice(0, 50).map((p) => (
              <Pressable
                key={p.idx}
                disabled={p.status === 'invalid'}
                onPress={() => setToggles((prev) => ({ ...prev, [p.idx]: !p.include }))}
                accessibilityLabel={`Row ${p.idx + 2} ${p.status}`}
              >
                <NBCard style={{ gap: 3, opacity: p.include ? 1 : 0.55, borderColor: p.status === 'invalid' ? COLORS.red : COLORS.black }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <Text style={{ fontFamily: F.black, fontSize: 13, color: COLORS.black, flex: 1 }} numberOfLines={2}>
                      {p.name || p.display || '(empty row)'}
                    </Text>
                    <Sticker text={p.include ? STATUS_LABEL[p.status] : 'SKIPPED'} variant={p.include ? STATUS_VARIANT[p.status] : 'black'} />
                  </View>
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={2}>
                    {[p.code && `Code: ${p.code}`, p.oem && `OEM: ${p.oem}`, p.sku && `SKU: ${p.sku}`, p.brand, p.price ? `₹${p.price}` : '', p.qty ? `Qty ${p.qty}` : ''].filter(Boolean).join(' · ') || p.display}
                  </Text>
                  <Text style={{ fontFamily: p.status === 'invalid' ? F.bodyBlack : F.body, fontSize: 11, color: p.status === 'invalid' ? COLORS.red : COLORS.muted }}>
                    Row {p.idx + 2} · {p.reason}
                  </Text>
                </NBCard>
              </Pressable>
            ))}

            {phase === 'importing' ? (
              <NBCard style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <ActivityIndicator size="small" color={COLORS.purple} />
                <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>
                  Importing… {progress.done}/{progress.total}
                </Text>
              </NBCard>
            ) : (
              <NBButton
                title={`Import ${previews.filter((p) => p.include).length} row(s) → ${target === 'both' ? 'Catalog + Inventory' : 'Catalog'}`}
                variant="lime"
                onPress={() => void runImport()}
                style={{ minHeight: 56 }}
              />
            )}
          </>
        ) : null}

        {phase === 'summary' ? (
          <NBCard style={{ gap: 8 }}>
            <Sticker text="IMPORT COMPLETE" variant="lime" />
            <Text style={{ fontFamily: F.body, fontSize: 13, color: COLORS.black }}>
              Catalog entries saved/updated: <Text style={{ fontFamily: F.bodyBlack }}>{summary.catalogOk}</Text>{'\n'}
              New stock parts added: <Text style={{ fontFamily: F.bodyBlack }}>{summary.inventoryOk}</Text>{'\n'}
              Skipped (duplicates/toggled off): <Text style={{ fontFamily: F.bodyBlack }}>{summary.skipped}</Text>
            </Text>
            {summary.failures.length ? (
              <View style={{ gap: 2 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.red }}>FAILED ROWS ({summary.failures.length})</Text>
                {summary.failures.slice(0, 25).map((f, i) => (
                  <Text key={i} style={{ fontFamily: F.body, fontSize: 11, color: COLORS.black }}>{f}</Text>
                ))}
                {summary.failures.length > 25 ? <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>…and {summary.failures.length - 25} more</Text> : null}
              </View>
            ) : (
              <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>No row failures.</Text>
            )}
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
              Safe to re-import this file later: known codes are classified as duplicates and never receive a second stock-IN.
            </Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <NBButton title="View catalog" variant="white" onPress={() => store.navigate('Catalog', {})} style={{ flex: 1 }} />
              <NBButton title="Done" variant="lime" onPress={() => { store.bump(); store.goBack(); }} style={{ flex: 1 }} />
            </View>
            <Pressable onPress={reset} style={{ alignSelf: 'center', padding: 6 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>Import another file</Text>
            </Pressable>
          </NBCard>
        ) : null}
      </View>

      <ModalSheet visible={pickField !== null} onClose={() => setPickField(null)} title={pickField ? `Map: ${BULK_FIELDS.find((f) => f.key === pickField)?.label}` : ''}>
        <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 380 }}>
          <Pressable onPress={() => { if (pickField) setFieldMapping(pickField, -1); setPickField(null); }} style={{ paddingVertical: 12, borderBottomWidth: 2, borderBottomColor: COLORS.borderSoft }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 14, color: COLORS.muted }}>— Ignore this field —</Text>
          </Pressable>
          {(table?.headers || []).map((h, i) => (
            <Pressable
              key={`${h}-${i}`}
              onPress={() => { if (pickField) setFieldMapping(pickField, i); setPickField(null); }}
              style={{ paddingVertical: 12, borderBottomWidth: 2, borderBottomColor: COLORS.borderSoft, flexDirection: 'row', justifyContent: 'space-between' }}
            >
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 14, color: COLORS.black, flex: 1 }} numberOfLines={1}>{h}</Text>
              {pickField && mapping[pickField] === i ? <Text style={{ fontFamily: F.black, color: COLORS.purple }}>✓</Text> : null}
            </Pressable>
          ))}
        </ScrollView>
      </ModalSheet>
    </ScrollView>
  );
}
