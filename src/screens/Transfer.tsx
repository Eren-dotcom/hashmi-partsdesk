// Multi-location stock transfer — full-lot move or partial split lot.

import { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Chip, EmptyState, F, ItemPhoto, NBButton, NBCard, NBInput, QtyStepper, ScreenHeader, Sticker,
} from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import {
  getItem, getItemByCode, listLocations, listTransfers, searchItemsSimple, transferStock,
} from '../db';
import { dateFmt } from '../format';
import { locationPath, type Item, type StockTransfer } from '../types';

export function TransferScreen({ params }: { params: Record<string, any> }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [item, setItem] = useState<Item | null>(null);
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<Item[]>([]);
  const [qty, setQty] = useState(1);
  const [warehouse, setWarehouse] = useState('');
  const [rack, setRack] = useState('');
  const [shelf, setShelf] = useState('');
  const [bin, setBin] = useState('');
  const [note, setNote] = useState('');
  const [nodes, setNodes] = useState<any[]>([]);
  const [history, setHistory] = useState<StockTransfer[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [n, h] = await Promise.all([listLocations(), listTransfers(20)]);
    setNodes(n);
    setHistory(h);
    if (params.itemId) {
      const it = await getItem(params.itemId);
      if (it) { setItem(it); setQty(it.qty || 1); }
    }
  }, [params.itemId]);

  useEffect(() => { void load(); }, [load, store.version]);

  const pickItem = useCallback((it: Item) => {
    setItem(it);
    setQty(it.qty || 1);
    setSearch('');
    setResults([]);
  }, []);

  const scanItem = useCallback(() => {
    store.openScanner({
      title: 'Scan part to transfer',
      mode: 'single',
      defaultDirection: 'IN',
      onCode: async (code) => {
        const it = await getItemByCode(code);
        store.closeScanner();
        if (it) { pickItem(it); store.toast(`${it.name} selected`); }
        else store.toast('That code is not in inventory');
      },
    });
  }, [store, pickItem]);

  const applyNode = useCallback((path: string, nodeType: string) => {
    const parts = path.split(' › ').map((s) => s.trim());
    if (nodeType === 'Warehouse') setWarehouse(parts[0] || '');
    else if (nodeType === 'Rack') { setWarehouse(parts[0] || warehouse); setRack(parts[1] || ''); }
    else if (nodeType === 'Shelf') { setWarehouse(parts[0] || warehouse); setRack(parts[1] || rack); setShelf(parts[2] || ''); }
    else if (nodeType === 'Bin') { setWarehouse(parts[0] || warehouse); setRack(parts[1] || rack); setShelf(parts[2] || shelf); setBin(parts[3] || ''); }
  }, [warehouse, rack, shelf]);

  const doTransfer = useCallback(async () => {
    if (!item) { store.toast('Pick a part first'); return; }
    if (!warehouse.trim() && !rack.trim() && !shelf.trim() && !bin.trim()) {
      Alert.alert('Target location needed', 'Enter at least the warehouse / rack for the destination.');
      return;
    }
    setBusy(true);
    try {
      const res = await transferStock(
        item.id, qty,
        { warehouse: warehouse.trim(), rack: rack.trim(), shelf: shelf.trim(), bin: bin.trim() },
        note.trim(), store.user?.name || 'Owner',
      );
      store.bump();
      store.toast(res.split ? `Split lot moved — ${qty} pcs now at the new location` : 'Whole lot moved to the new location');
      const moved = await getItem(res.movedItemId);
      if (moved) { setItem(moved); setQty(moved.qty || 1); }
      await load();
    } catch (e:any) {
      Alert.alert('Transfer failed', e?.message || 'Try again');
    } finally { setBusy(false); }
  }, [item, qty, warehouse, rack, shelf, bin, note, store, load]);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 86 }}>
      <ScreenHeader title="Stock Transfer" subtitle="Shop ⇄ godown ⇄ rack" onBack={store.goBack} badge={<Sticker text="MOVE" variant="lime" />} />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <NBInput label="Find part" value={search} onChangeText={async (v) => { setSearch(v); setResults(v.trim() ? await searchItemsSimple(v, 15) : []); }} placeholder="Name / SKU…" />
          </View>
          <NBButton title="⌗ Scan" variant="black" onPress={scanItem} style={{ alignSelf: 'flex-end' }} textStyle={{ color: COLORS.lime }} />
        </View>
        {results.map((it) => (
          <Pressable key={it.id} onPress={() => pickItem(it)}>
            <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center', borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 12, backgroundColor: COLORS.white, padding: 9 }}>
              <ItemPhoto item={it} size={46} />
              <View style={{ flex: 1 }}>
                <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }} numberOfLines={1}>{it.name}</Text>
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{locationPath(it) || 'no location'} · {it.qty} pcs</Text>
              </View>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>PICK</Text>
            </View>
          </Pressable>
        ))}

        {item ? (
          <>
            <NBCard style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
              <ItemPhoto item={item} size={64} />
              <View style={{ flex: 1 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 16, color: COLORS.black }} numberOfLines={1}>{item.name}</Text>
                <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
                  FROM: {locationPath(item) || 'Not set'} · {item.qty} pcs available
                </Text>
              </View>
            </NBCard>

            <View style={{ gap: 8 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>QTY TO MOVE (full lot = set to {item.qty})</Text>
              <QtyStepper value={qty} onChange={setQty} min={1} max={item.qty} big />
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                Full-lot moves update this part&apos;s location. Partial moves create a split lot at the target with its own ledger trail.
              </Text>
            </View>

            <View style={{ gap: 8 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>TO LOCATION</Text>
              {nodes.length ? (
                <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                  {nodes.slice(0, 14).map((n) => (
                    <Chip key={n.id} label={n.path} small onPress={() => applyNode(n.path, n.type)} />
                  ))}
                </ScrollView>
              ) : null}
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ flex: 1 }}><NBInput label="Warehouse" value={warehouse} onChangeText={setWarehouse} placeholder="Main Shop" /></View>
                <View style={{ flex: 1 }}><NBInput label="Rack" value={rack} onChangeText={setRack} placeholder="e.g. A-04" /></View>
              </View>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ flex: 1 }}><NBInput label="Shelf" value={shelf} onChangeText={setShelf} placeholder="Shelf 2" /></View>
                <View style={{ flex: 1 }}><NBInput label="Bin" value={bin} onChangeText={setBin} placeholder="Bin 1" /></View>
              </View>
              <NBInput label="Note (optional)" value={note} onChangeText={setNote} placeholder="e.g. Moved to godown for bulk storage" />
            </View>

            <NBButton title={`⇄ Transfer ${qty} pcs`} loading={busy} disabled={item.qty <= 0} onPress={() => void doTransfer()} />
          </>
        ) : (
          <EmptyState stickerText="PICK A PART" art="search" title="Nothing selected" message="Search or scan the part you want to move between shop, godown, racks or bins." />
        )}

        <View>
          <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>Transfer history</Text>
          {history.length === 0 ? (
            <Text style={{ fontFamily: F.body, color: COLORS.muted, paddingVertical: 8 }}>No transfers yet.</Text>
          ) : history.map((t) => (
            <NBCard key={t.id} style={{ padding: 11, marginTop: 8 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>
                {t.itemName} × {t.qty}
              </Text>
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                {t.fromPath || '—'} → {t.toPath || '—'} · {dateFmt(t.createdAt)}{t.note ? ` · ${t.note}` : ''}
              </Text>
            </NBCard>
          ))}
        </View>
      </View>
    </ScrollView>
  );
}
