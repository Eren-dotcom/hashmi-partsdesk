// Supplier invoice photo → OCR (OCR.space) → review → Add All stock-in.
// Manual line entry is always available and works fully offline.

import { useCallback, useEffect, useState } from 'react';
import { Alert, Image, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, F, NBButton, NBCard, NBInput, ScreenHeader, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { createSupplierInvoiceWithStock, listSupplierInvoices, listSuppliers } from '../db';
import { dateFmt, inr, parseMoney, parseQty } from '../format';
import { ocrImageSmart, persistPhoto, pickPhoto, scanInvoiceDocument } from '../services';
import type { Supplier, SupplierInvoice } from '../types';

interface DraftLine { key: string; name: string; sku: string; qty: string; purchase: string; selling: string }

export function SupplierOcrScreen({ params }: { params: Record<string, any> }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [supplierId, setSupplierId] = useState<string>(params.supplierId || '');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [photoUri, setPhotoUri] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrError, setOcrError] = useState('');
  const [rawText, setRawText] = useState('');
  const [ocrSourceLabel, setOcrSourceLabel] = useState('');
  const [showRaw, setShowRaw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<SupplierInvoice[]>([]);

  const load = useCallback(async () => {
    const [s, h] = await Promise.all([listSuppliers(), listSupplierInvoices(10)]);
    setSuppliers(s);
    setHistory(h);
  }, []);

  useEffect(() => { void load(); }, [load, store.version]);

  const runOcr = useCallback(async (uri: string) => {
    setPhotoUri(uri);
    setOcrError('');
    setOcrBusy(true);
    try {
      const res = await ocrImageSmart(uri, store.settings?.ocrApiKey || '');
      setRawText(res.rawText);
      setOcrSourceLabel(res.sourceLabel || '');
      if (!res.lines.length) {
        setOcrError('OCR read the page but found no priced lines. Check the raw text below, then fix lines manually.');
        return;
      }
      setLines(res.lines.map((l, i) => ({
        key: `ocr-${i}-${Date.now()}`,
        name: l.name, sku: l.sku, qty: String(l.qty), purchase: String(l.purchasePrice), selling: '',
      })));
      store.toast(`OCR (${res.sourceLabel || 'cloud'}) read ${res.lines.length} line(s) — review every field before stocking in`);
    } catch (e:any) {
      setOcrError(e?.message || 'OCR failed. Enter the lines manually below — that works offline.');
    } finally {
      setOcrBusy(false);
    }
  }, [store]);

  const capture = useCallback(async (kind: 'scan' | 'camera' | 'gallery') => {
    try {
      let uri: string | null = null;
      if (kind === 'scan') uri = await scanInvoiceDocument();
      else uri = await pickPhoto(kind);
      if (!uri) {
        if (kind === 'scan') store.toast('Document scanner cancelled — use photo/gallery or manual lines');
        return;
      }
      const saved = await persistPhoto(uri, 'supplier-invoice');
      void runOcr(saved);
    } catch (e:any) {
      setOcrError(e?.message || 'Could not capture invoice');
    }
  }, [runOcr, store]);

  const addBlankLine = useCallback(() => {
    setLines((prev) => [...prev, { key: `m-${Date.now()}`, name: '', sku: '', qty: '1', purchase: '', selling: '' }]);
  }, []);

  const setLine = useCallback((key: string, patch: Partial<DraftLine>) => {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }, []);

  const addAll = useCallback(async () => {
    const valid = lines.filter((l) => l.name.trim() && parseQty(l.qty) > 0);
    if (!valid.length) { Alert.alert('No lines', 'Add at least one reviewed line with name + qty.'); return; }
    const supplier = suppliers.find((s) => s.id === supplierId);
    setBusy(true);
    try {
      const res = await createSupplierInvoiceWithStock(
        supplier?.id || '', supplier?.name || 'Local Purchase',
        invoiceNo.trim(), photoUri,
        valid.map((l) => ({
          name: l.name.trim(), sku: l.sku.trim(), qty: parseQty(l.qty),
          purchasePrice: parseMoney(l.purchase), sellingPrice: parseMoney(l.selling) || parseMoney(l.purchase),
          gstRate: 18,
        })),
        store.user?.name || 'Owner',
      );
      store.bump();
      Alert.alert(
        'Stocked in ✓',
        `Supplier invoice ${res.invoice.invoiceNo || invoiceNo || ''} saved.\nNew parts created: ${res.createdItems} · Existing parts topped up: ${res.updatedItems} · Value ${inr(res.invoice.total)}`,
        [{ text: 'Done', onPress: () => store.goBack() }],
      );
    } catch (e:any) {
      Alert.alert('Stock-in failed', e?.message || 'Try again');
    } finally { setBusy(false); }
  }, [lines, suppliers, supplierId, invoiceNo, photoUri, store]);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: 120 }}>
      <ScreenHeader title="Supplier Invoice OCR" subtitle="Photo → read lines → stock in" onBack={store.goBack} badge={<Sticker text="OCR" variant="purple" />} />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <NBInput label="Supplier invoice no." value={invoiceNo} onChangeText={setInvoiceNo} placeholder="As printed on the bill" />

        <View style={{ gap: 8 }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>SUPPLIER</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Chip label="Local Purchase" selected={supplierId === ''} onPress={() => setSupplierId('')} small />
            {suppliers.map((s) => <Chip key={s.id} label={s.name} selected={supplierId === s.id} onPress={() => setSupplierId(s.id)} small />)}
          </View>
          {suppliers.length === 0 ? (
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
              No suppliers saved yet — book as Local Purchase, or add suppliers in Suppliers & PO.
            </Text>
          ) : null}
        </View>

        <View style={{ flexDirection: 'row', gap: 8 }}>
          <NBButton title="📄 Scan document" onPress={() => void capture('scan')} style={{ flex: 1 }} />
          <NBButton title="📷 Photo" variant="black" onPress={() => void capture('camera')} style={{ flex: 1 }} textStyle={{ color: COLORS.lime }} />
          <NBButton title="🖼 Gallery" variant="white" onPress={() => void capture('gallery')} style={{ flex: 1 }} />
        </View>

        {photoUri ? (
          <View style={{ borderWidth: 3, borderColor: COLORS.black, borderRadius: 14, overflow: 'hidden', backgroundColor: COLORS.white }}>
            <Image source={{ uri: photoUri }} style={{ width: '100%', height: 210 }} resizeMode="cover" />
            <View style={{ padding: 10, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>Bill photo attached</Text>
              <NBButton title={ocrBusy ? 'Reading…' : '↻ Re-read OCR'} variant="lime" loading={ocrBusy} onPress={() => void runOcr(photoUri)} style={{ paddingVertical: 8, minHeight: 40 }} />
            </View>
          </View>
        ) : (
          <NBCard style={{ padding: 11 }}>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
              Tip: lay the bill flat in daylight. “Scan document” uses the phone&apos;s document scanner and crops the page edges for you.
            </Text>
          </NBCard>
        )}

        {ocrError ? (
          <View style={{
            borderWidth: 3, borderColor: COLORS.black, borderRadius: 14, backgroundColor: COLORS.white, padding: 12, gap: 6,
          }}>
            <Sticker text="OCR NEEDS ATTENTION" variant="purple" />
            <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>{ocrError}</Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
              Manual fallback is right below — type the lines and Add All. It works fully offline. (OCR needs internet + an OCR.space key in Settings; the shared demo key is rate-limited.)
            </Text>
          </View>
        ) : null}

        {ocrSourceLabel && rawText ? (
          <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.purple }}>
            Read by {ocrSourceLabel} — nothing is saved until you review and tap the stock-in button below.
          </Text>
        ) : null}
        {showRaw && rawText ? (
          <View style={{
            borderWidth: 3, borderColor: COLORS.black, borderRadius: 14, backgroundColor: COLORS.black, padding: 12,
          }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.lime }}>RAW OCR TEXT</Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.white, marginTop: 6 }}>{rawText}</Text>
          </View>
        ) : null}
        {rawText ? (
          <NBButton
            title={showRaw ? 'Hide raw OCR text' : 'Show raw OCR text'}
            variant="white"
            onPress={() => setShowRaw((v) => !v)}
            style={{ alignSelf: 'flex-start', paddingVertical: 8, minHeight: 40 }}
          />
        ) : null}

        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>REVIEW LINES</Text>
          <NBButton title="＋ Manual line" variant="white" onPress={addBlankLine} style={{ paddingVertical: 8, minHeight: 42 }} />
        </View>

        {lines.length === 0 ? (
          <Text style={{ fontFamily: F.bodyBold, color: COLORS.muted }}>
            No lines yet. Scan the bill above, or tap “Manual line” and type them — Add All creates new parts automatically and tops up existing SKUs.
          </Text>
        ) : lines.map((l) => (
          <View key={l.key} style={{
            borderWidth: 3, borderColor: COLORS.black, borderRadius: 14, backgroundColor: COLORS.white, padding: 12, gap: 8,
            shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
          }}>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 2 }}><NBInput label="Part name" value={l.name} onChangeText={(v) => setLine(l.key, { name: v })} /></View>
              <View style={{ flex: 1 }}><NBInput label="SKU" value={l.sku} onChangeText={(v) => setLine(l.key, { sku: v })} placeholder="auto if blank" /></View>
              <Pressable onPress={() => setLines((p) => p.filter((x) => x.key !== l.key))} style={{
                width: 42, height: 42, borderRadius: 11, borderWidth: 2.5, borderColor: COLORS.black,
                backgroundColor: COLORS.red, alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-end',
              }}>
                <Text style={{ fontFamily: F.black, color: COLORS.white }}>✕</Text>
              </Pressable>
            </View>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}><NBInput label="Qty in" value={l.qty} onChangeText={(v) => setLine(l.key, { qty: v })} keyboardType="number-pad" /></View>
              <View style={{ flex: 1 }}><NBInput label="Purchase ₹" value={l.purchase} onChangeText={(v) => setLine(l.key, { purchase: v })} keyboardType="decimal-pad" /></View>
              <View style={{ flex: 1 }}><NBInput label="Selling ₹" value={l.selling} onChangeText={(v) => setLine(l.key, { selling: v })} placeholder="= purchase" keyboardType="decimal-pad" /></View>
            </View>
          </View>
        ))}

        <NBButton title={`✔ ADD ALL TO STOCK (${lines.filter((l) => l.name.trim()).length} lines)`} loading={busy} disabled={!lines.length} onPress={() => void addAll()} />

        {history.length ? (
          <View style={{ marginTop: 8 }}>
            <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>Recent supplier invoices</Text>
            {history.map((h) => (
              <NBCard key={h.id} style={{ padding: 10, marginTop: 8 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }} numberOfLines={1}>{h.supplierName}</Text>
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                      {dateFmt(h.createdAt)} · bill {h.invoiceNo || 'no no.'}
                    </Text>
                  </View>
                  <Text style={{ fontFamily: F.black, fontSize: 14, color: COLORS.black }}>{inr(h.total)}</Text>
                </View>
              </NBCard>
            ))}
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}
