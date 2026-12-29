// Bulk scan queue — duplicates merge, Confirm All = one transaction.
// Modes: STOCK IN batch, STOCK OUT batch, or straight into the billing cart.

import { useCallback, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { F, NBButton, NBCard, ScreenHeader, Segmented, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore, type BulkEntry } from '../store';
import { applyStockBatch, getItemByCode } from '../db';
import { parseScannedCode } from '../services';

type Mode = 'stock-in' | 'stock-out' | 'bill';

interface ConfirmResult {
  applied: number;
  pcs: number;
  unknowns: string[];
  mode: Mode;
}

export function BulkScanScreen({ params }: { params: Record<string, any> }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [mode, setMode] = useState<Mode>(params.mode === 'bill' ? 'bill' : 'stock-in');
  const [result, setResult] = useState<ConfirmResult | null>(null);

  const openBulk = useCallback(() => {
    const direction: 'IN' | 'OUT' = mode === 'stock-out' ? 'OUT' : 'IN';
    store.openScanner({
      title: mode === 'bill' ? 'Bulk scan → billing cart' : mode === 'stock-in' ? 'Bulk scan · STOCK IN' : 'Bulk scan · STOCK OUT',
      mode: 'bulk',
      defaultDirection: direction,
      onCode: () => undefined, // bulk mode collects into its own queue
      onBulkConfirm: async (entries: BulkEntry[]) => {
        // Merge duplicates defensively (scanner already merges, but be certain).
        const merged = new Map<string, BulkEntry>();
        for (const e of entries) {
          const key = `${e.code.toUpperCase()}|${e.direction}`;
          const cur = merged.get(key);
          if (cur) cur.qty += e.qty;
          else merged.set(key, { ...e, code: parseScannedCode(e.code).sku || e.code });
        }
        const list = [...merged.values()];
        const unknowns: string[] = [];
        type Op = { itemId: string; delta: number; reason: 'STOCK_IN' | 'STOCK_OUT'; note: string; qty: number };
        const ops: Op[] = [];
        const cartAdds: Array<{ itemId: string; qty: number; name: string }> = [];

        for (const e of list) {
          const item = await getItemByCode(e.code);
          if (!item) { unknowns.push(e.code); continue; }
          if (mode === 'bill') {
            cartAdds.push({ itemId: item.id, qty: e.qty, name: item.name });
          } else {
            ops.push({
              itemId: item.id,
              delta: e.direction === 'IN' ? e.qty : -e.qty,
              reason: e.direction === 'IN' ? 'STOCK_IN' : 'STOCK_OUT',
              note: `Bulk scan ${e.code}`, qty: e.qty,
            });
          }
        }

        if (mode === 'bill') {
          for (const a of cartAdds) store.addToCart(a.itemId, a.qty);
          setResult({ applied: cartAdds.length, pcs: cartAdds.reduce((s, a) => s + a.qty, 0), unknowns, mode });
          store.bump();
          store.toast(`Bulk scan: ${cartAdds.length} part(s) added to the bill`);
          if (unknowns.length) {
            store.closeScanner();
            store.navigate('CodeLookup', { code: unknowns.join(' ') });
            store.toast(`${unknowns.length} unknown code(s) — fetching real details…`);
          }
        } else {
          if (ops.length) {
            // ONE transaction: all-or-nothing (oversell on any line aborts all).
            await applyStockBatch(
              ops.map((o) => ({ itemId: o.itemId, delta: o.delta, reason: o.reason, note: o.note })),
              'bulk_scan', `bulk-${Date.now()}`, store.user?.name || 'Owner',
            );
          }
          setResult({ applied: ops.length, pcs: ops.reduce((s, o) => s + o.qty, 0), unknowns, mode });
          store.bump();
          store.toast(`Bulk ${mode === 'stock-in' ? 'IN' : 'OUT'} applied: ${ops.length} part(s)`);
          if (unknowns.length) {
            store.closeScanner();
            store.navigate('CodeLookup', { code: unknowns.join(' ') });
            store.toast(`${unknowns.length} unknown code(s) — fetching real details…`);
          }
        }
      },
    });
  }, [mode, store]);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 86 }}>
      <ScreenHeader title="Bulk Scan" subtitle="Scan a stack of boxes in seconds" onBack={store.goBack} badge={<Sticker text="QUEUE" variant="purple" />} />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <Text style={{ fontFamily: F.body, fontSize: 13, color: COLORS.muted }}>
          Point the camera at one barcode after another. Duplicates merge into a single qty. Nothing is applied until you tap
          <Text style={{ fontFamily: F.bodyBlack, color: COLORS.black }}> Confirm All</Text> — then known parts apply in ONE transaction.
          Unknown codes are listed afterwards so you can add them properly (nothing is invented).
        </Text>

        <Segmented
          options={[
            { value: 'stock-in', label: '▼ STOCK IN' },
            { value: 'stock-out', label: '▲ STOCK OUT' },
            { value: 'bill', label: '⚡ BILLING' },
          ]}
          value={mode}
          onChange={(v) => { setMode(v); setResult(null); }}
        />

        <NBButton title="◉ Open bulk scanner" onPress={openBulk} />
        <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, textAlign: 'center' }}>
          Works with QR, EAN-13, UPC-A, Code128/39 and DataMatrix · torch · manual code · gallery photo · duplicates merge
        </Text>

        {result ? (
          <NBCard>
            <Sticker text="CONFIRMED ✓" variant="lime" />
            <Text style={{ fontFamily: F.black, fontSize: 18, color: COLORS.black, marginTop: 8 }}>
              {result.applied} part(s) · {result.pcs} pcs applied
            </Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
              Mode: {result.mode === 'bill' ? 'added to billing cart' : result.mode === 'stock-in' ? 'stock IN (one transaction)' : 'stock OUT (one transaction, oversell-guarded)'}
            </Text>
            {result.mode === 'bill' ? (
              <NBButton title="Go to Fast Billing →" variant="black" onPress={() => store.resetTo('Billing', {})} textStyle={{ color: COLORS.lime }} style={{ marginTop: 10 }} />
            ) : (
              <NBButton title="View inventory →" variant="black" onPress={() => store.resetTo('Inventory', {})} textStyle={{ color: COLORS.lime }} style={{ marginTop: 10 }} />
            )}
            {result.unknowns.length > 0 ? (
              <View style={{ marginTop: 12, gap: 8 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.red }}>
                  {result.unknowns.length} unknown code(s) — not applied. Add them as parts:
                </Text>
                {result.unknowns.map((code) => (
                  <View key={code} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Text style={{ flex: 1, fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>{code}</Text>
                    <NBButton
                      title="＋ Add part"
                      variant="lime"
                      onPress={() => store.navigate('CodeLookup', { code })}
                      style={{ paddingVertical: 8, minHeight: 40 }}
                    />
                  </View>
                ))}
              </View>
            ) : (
              <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.purple, marginTop: 8 }}>
                Every scanned code matched a known part ✓
              </Text>
            )}
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, marginTop: 8 }}>
              Bulk-to-bill: the cart total is recomputed from live selling prices in Fast Billing — open it to see the real ₹ total.
            </Text>
          </NBCard>
        ) : (
          <NBCard>
            <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>Used for</Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, marginTop: 4 }}>
              Morning godown stock-in · dispatch stock-out · fitting a full car set onto one bill in under a minute · monthly stock-take corrections (via Stock OUT/IN with a note).
            </Text>
          </NBCard>
        )}

        <Pressable onPress={() => Alert.alert('Example flow', '1) Choose STOCK IN.\n2) Scan 20 boxes — duplicates merge.\n3) Confirm All applies one transaction.\n4) Unknown codes get an “Add part” button each.')} style={{ alignSelf: 'center' }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>How bulk scan works →</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}
