// Batch QR label printing — shelf labels with QR + barcode stripes + price.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Image, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { F, ItemPhoto, NBButton, NBCard, NBInput, QtyStepper, ScreenHeader, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { getItem, searchItemsSimple } from '../db';
import { inr } from '../format';
import { labelsHtml, printHtml, printHtmlToPdf, qrDataUrl, shareFile, type LabelData } from '../services';
import { locationPath, type Item } from '../types';

export function LabelsScreen({ params }: { params: Record<string, any> }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<Item[]>([]);
  const [selected, setSelected] = useState<Map<string, { item: Item; copies: number }>>(new Map());
  const [qrById, setQrById] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!params.itemId) return;
    let live = true;
    (async () => {
      const it = await getItem(params.itemId);
      if (it && live) {
        setSelected(new Map([[it.id, { item: it, copies: 1 }]]));
      }
    })();
    return () => { live = false; };
  }, [params.itemId]);

  useEffect(() => {
    let live = true;
    (async () => {
      const next: Record<string, string> = {};
      for (const { item } of selected.values()) {
        if (!qrById[item.id]) {
          const payload = JSON.stringify({
            sku: item.sku, name: item.name, price: item.sellingPrice,
            brand: item.brand, location: locationPath(item),
          });
          next[item.id] = await qrDataUrl(payload).catch(() => '');
        }
      }
      if (live && Object.keys(next).length) {
        setQrById((prev) => ({ ...prev, ...next }));
      }
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  const toggle = useCallback((item: Item) => {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(item.id)) next.delete(item.id);
      else next.set(item.id, { item, copies: 1 });
      return next;
    });
  }, []);

  const setCopies = useCallback((id: string, copies: number) => {
    setSelected((prev) => {
      const next = new Map(prev);
      const cur = next.get(id);
      if (cur) next.set(id, { ...cur, copies: Math.max(1, copies) });
      return next;
    });
  }, []);

  const labelData = useMemo<LabelData[]>(() => {
    const out: LabelData[] = [];
    for (const { item, copies } of selected.values()) {
      for (let i = 0; i < copies; i++) {
        out.push({
          name: item.name, sku: item.sku, brand: item.brand || 'HASHMI',
          // Printed shelf price = MRP when set, else selling price. The QR
          // payload intentionally keeps the ex-GST selling price, which is
          // what scan-back (Add Part QR apply) is built around.
          price: item.mrp && item.mrp > 0 ? item.mrp : item.sellingPrice, location: locationPath(item) || 'Location not set',
          qr: qrById[item.id] || '',
        });
      }
    }
    return out;
  }, [selected, qrById]);

  const buildPdf = useCallback(async (): Promise<string> => {
    const ready = labelData.filter((l) => l.qr);
    if (!ready.length) throw new Error('QR images are still preparing — wait a second');
    return printHtmlToPdf(labelsHtml(ready));
  }, [labelData]);

  const sharePdf = useCallback(async () => {
    setBusy(true);
    try {
      const uri = await buildPdf();
      const ok = await shareFile(uri, 'Hashmi shelf labels', 'application/pdf');
      if (!ok) store.toast('Sharing is not available on this device');
    } catch (e:any) {
      store.toast(e?.message || 'Label PDF failed');
    } finally { setBusy(false); }
  }, [buildPdf, store]);

  const doPrint = useCallback(async () => {
    if (!labelData.length) return;
    setBusy(true);
    try {
      await printHtml(labelsHtml(labelData.filter((l) => l.qr)));
    } catch {
      store.toast('Printing unavailable on this device — sharing the PDF instead');
      await sharePdf();
    } finally { setBusy(false); }
  }, [labelData, sharePdf]);

  const scanAdd = useCallback(() => {
    store.openScanner({
      title: 'Scan part for labels',
      mode: 'single',
      defaultDirection: 'IN',
      onCode: async (code) => {
        const { getItemByCode } = await import('../db');
        const item = await getItemByCode(code);
        if (!item) {
          store.closeScanner();
          store.navigate('CodeLookup', { code });
          store.toast('Not in inventory — fetching real details first…');
          return;
        }
        toggle(item);
        store.toast(`${item.name} added to labels`);
      },
    });
  }, [store, toggle]);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: 120 }}>
      <ScreenHeader
        title="QR Labels"
        subtitle="Shelf labels staff can scan back instantly"
        onBack={store.goBack}
        badge={<Sticker text={`${labelData.length} LABELS`} variant="lime" />}
        right={
          <Pressable onPress={scanAdd} style={{
            minHeight: 44, paddingHorizontal: 12, borderRadius: 11, borderWidth: 3, borderColor: COLORS.black,
            backgroundColor: COLORS.lime, alignItems: 'center', justifyContent: 'center',
            shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
          }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>⌗ SCAN</Text>
          </Pressable>
        }
      />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <NBInput label="Find parts for labels" value={search} onChangeText={async (v) => { setSearch(v); setResults(v.trim() ? await searchItemsSimple(v, 20) : []); }} placeholder="Name / SKU…" />

        {results.map((it) => {
          const isSel = selected.has(it.id);
          return (
            <Pressable key={it.id} onPress={() => toggle(it)}>
              <View style={{
                flexDirection: 'row', gap: 10, alignItems: 'center', borderWidth: 3, borderColor: COLORS.black,
                borderRadius: 13, backgroundColor: isSel ? COLORS.lime : COLORS.white, padding: 10,
              }}>
                <ItemPhoto item={it} size={50} />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 14, color: COLORS.black }} numberOfLines={1}>{it.name}</Text>
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{it.sku} · {inr(it.sellingPrice)}</Text>
                </View>
                <Text style={{ fontFamily: F.black, fontSize: 14, color: COLORS.black }}>{isSel ? '✓ IN' : '＋ ADD'}</Text>
              </View>
            </Pressable>
          );
        })}

        {selected.size > 0 ? (
          <View style={{ gap: 10 }}>
            <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>Selected ({selected.size} part(s) · {labelData.length} labels)</Text>
            {[...selected.values()].map(({ item, copies }) => (
              <NBCard key={item.id} style={{ padding: 12 }}>
                <View style={{ flexDirection: 'row', gap: 12 }}>
                  {qrById[item.id] ? (
                    <Image source={{ uri: qrById[item.id] }} style={{ width: 92, height: 92, borderWidth: 3, borderColor: COLORS.black, borderRadius: 10 }} />
                  ) : (
                    <View style={{ width: 92, height: 92, borderWidth: 3, borderColor: COLORS.black, borderRadius: 10, backgroundColor: COLORS.bg, alignItems: 'center', justifyContent: 'center' }}>
                      <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted }}>QR…</Text>
                    </View>
                  )}
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 15, color: COLORS.black }} numberOfLines={2}>{item.name}</Text>
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{item.sku} · {item.brand}</Text>
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{locationPath(item) || 'Location not set'}</Text>
                    <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black, marginTop: 4 }}>{inr(item.sellingPrice)}</Text>
                  </View>
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>COPIES</Text>
                    <QtyStepper value={copies} onChange={(n) => setCopies(item.id, n)} min={1} max={200} />
                  </View>
                  <Pressable onPress={() => toggle(item)}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.red }}>Remove ✕</Text>
                  </Pressable>
                </View>
              </NBCard>
            ))}

            <NBButton title={`📄 Generate label PDF (${labelData.length})`} loading={busy} onPress={() => void sharePdf()} />
            <NBButton title="🖨 Print labels" variant="black" onPress={() => void doPrint()} textStyle={{ color: COLORS.lime }} />
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, textAlign: 'center' }}>
              Each QR encodes SKU + name + price + location — scanning it anywhere in Hashmi fills that part instantly.
            </Text>
          </View>
        ) : (
          <Text style={{ fontFamily: F.bodyBold, color: COLORS.muted }}>
            No parts selected yet. Search, scan, or open Labels from a part&apos;s detail screen.
          </Text>
        )}
      </View>
    </ScrollView>
  );
}
