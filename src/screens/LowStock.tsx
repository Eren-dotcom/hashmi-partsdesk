// (7) Low Stock — critical/low/out tabs, per-part reorder, Generate PO.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Linking, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Chip, EmptyState, F, ItemPhoto, ModalSheet, NBButton, NBCard, NBInput, QtyStepper, ScreenHeader, Skeleton, Sticker,
} from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { createPO, getItemByCode, getLowStockItems, listSuppliers } from '../db';
import { inr, num } from '../format';
import { stockLevel, type Item, type Supplier } from '../types';
import { buildSupplierOrderMessage, buildWhatsAppUrl, normalizeWhatsAppNumber } from '../features';

type Tab = 'ALL' | 'CRITICAL' | 'LOW' | 'OUT';

function suggestionQty(item: Item): number {
  const lvl = Math.max(1, item.minStockLevel || 5);
  return Math.max(1, lvl * 2 - item.qty);
}

export function LowStockScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [items, setItems] = useState<Item[]>([]);
  const [tab, setTab] = useState<Tab>('ALL');
  const [qtyMap, setQtyMap] = useState<Record<string, number>>({});
  const [waOpen, setWaOpen] = useState(false);
  const [waMessage, setWaMessage] = useState('');
  const [waPhone, setWaPhone] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [poOpen, setPoOpen] = useState(false);
  const [poTargets, setPoTargets] = useState<Item[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [supplierId, setSupplierId] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const list = await getLowStockItems('ALL');
    setItems(list);
    setQtyMap((prev) => {
      const next = { ...prev };
      for (const i of list) if (next[i.id] === undefined) next[i.id] = suggestionQty(i);
      return next;
    });
    setLoaded(true);
  }, []);

  useEffect(() => { void load(); }, [load, store.version]);

  const counts = useMemo(() => ({
    ALL: items.length,
    CRITICAL: items.filter((i) => stockLevel(i) === 'CRITICAL').length,
    LOW: items.filter((i) => stockLevel(i) === 'LOW').length,
    OUT: items.filter((i) => stockLevel(i) === 'OUT').length,
  }), [items]);

  const filtered = useMemo(
    () => (tab === 'ALL' ? items : items.filter((i) => stockLevel(i) === tab)),
    [items, tab],
  );

  const estValue = useMemo(
    () => filtered.reduce((s, i) => s + (qtyMap[i.id] ?? suggestionQty(i)) * i.purchasePrice, 0),
    [filtered, qtyMap],
  );

  const openWhatsAppOrder = useCallback((targets: Item[]) => {
    const supplier = suppliers.find((s) => s.id === supplierId);
    const lines = targets.map((i) => ({
      name: i.name,
      sku: i.sku,
      qty: qtyMap[i.id] ?? suggestionQty(i),
    }));
    setWaMessage(buildSupplierOrderMessage({
      shopName: store.settings?.shopName,
      supplierName: supplier?.name,
      lines,
    }));
    setWaPhone(supplier?.phone || '');
    setWaOpen(true);
  }, [suppliers, supplierId, qtyMap, store.settings]);

  const sendWhatsAppOrder = useCallback(async () => {
    const url = buildWhatsAppUrl(waPhone, waMessage);
    if (!url) {
      store.toast('Add a valid 10-digit supplier WhatsApp number first — Suppliers screen');
      return;
    }
    try {
      await Linking.openURL(url);
      setWaOpen(false);
      store.toast('Order opened in WhatsApp ✓');
    } catch {
      store.toast('Could not open WhatsApp — check it is installed, or copy the message');
    }
  }, [waPhone, waMessage, store]);

  const openPoFor = useCallback(async (targets: Item[]) => {
    setPoTargets(targets);
    setSuppliers(await listSuppliers());
    setSupplierId('');
    setPoOpen(true);
  }, []);

  const confirmPO = useCallback(async () => {
    const supplier = suppliers.find((s) => s.id === supplierId);
    setBusy(true);
    try {
      const po = await createPO(
        supplier?.id || '',
        supplier?.name || 'Local Purchase',
        poTargets.map((i) => ({
          itemId: i.id, name: i.name, sku: i.sku,
          qty: qtyMap[i.id] ?? suggestionQty(i),
          purchasePrice: i.purchasePrice, sellingPrice: i.sellingPrice, gstRate: i.gstRate,
        })),
        'Created from Low Stock screen',
        store.user?.name || 'Owner',
      );
      store.bump();
      setPoOpen(false);
      Alert.alert('PO created', `${po.poNo} for ${poTargets.length} part(s) — ${inr(po.total)} estimated. Open Suppliers → Purchase Orders to receive stock when it arrives.`, [
        { text: 'View PO', onPress: () => store.navigate('Suppliers', { poId: po.id }) },
        { text: 'Done', style: 'cancel' },
      ]);
      await load();
    } catch (e:any) {
      store.toast(e?.message || 'PO failed');
    } finally { setBusy(false); }
  }, [suppliers, supplierId, poTargets, qtyMap, store, load]);

  const scanFind = useCallback(() => {
    store.openScanner({
      title: 'Scan low-stock part',
      mode: 'single',
      defaultDirection: 'IN',
      onCode: async (code) => {
        const item = await getItemByCode(code);
        store.closeScanner();
        if (item) store.navigate('ItemDetail', { itemId: item.id });
        else { store.navigate('CodeLookup', { code }); store.toast('Not in inventory — fetching real details…'); }
      },
    });
  }, [store]);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: 120 }}>
      <ScreenHeader
        title="Low Stock"
        subtitle="DON'T LOSE SALES"
        onBack={store.goBack}
        badge={<Sticker text={`${counts.ALL} ITEMS`} variant="purple" />}
        right={
          <Pressable onPress={scanFind} style={{
            minHeight: 44, paddingHorizontal: 12, borderRadius: 11, borderWidth: 3, borderColor: COLORS.black,
            backgroundColor: COLORS.lime, alignItems: 'center', justifyContent: 'center',
            shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
          }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>⌗ SCAN</Text>
          </Pressable>
        }
      />

      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <View style={{
          backgroundColor: COLORS.purple, borderWidth: 3, borderColor: COLORS.black, borderRadius: 16, padding: 14,
          shadowColor: COLORS.black, shadowOffset: { width: 4, height: 4 }, shadowOpacity: 1, shadowRadius: 0, elevation: 3,
        }}>
          <Text style={{ fontFamily: F.black, fontSize: 18, color: COLORS.white }}>
            ⚠ {counts.ALL} part{counts.ALL === 1 ? '' : 's'} running low!
          </Text>
          <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.white }}>
            Reorder before you run out.{counts.OUT > 0 ? ` ${counts.OUT} already out of stock.` : ''}
          </Text>
          <NBButton
            title="ORDER ALL →"
            variant="black"
            disabled={!filtered.length}
            onPress={() => void openPoFor(filtered)}
            style={{ marginTop: 10 }}
            textStyle={{ color: COLORS.lime }}
          />
        </View>

        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          {(['ALL', 'CRITICAL', 'LOW', 'OUT'] as Tab[]).map((tb) => (
            <Chip
              key={tb}
              label={`${tb} (${counts[tb]})`}
              selected={tab === tb}
              onPress={() => setTab(tb)}
            />
          ))}
        </View>

        {!loaded ? (
          <View style={{ gap: 10 }}><Skeleton height={100} /><Skeleton height={100} /><Skeleton height={100} /></View>
        ) : filtered.length === 0 ? (
          <EmptyState
            stickerText="ALL OK ✓" art="lowstock"
            title={items.length === 0 ? 'Nothing is running low' : 'Nothing in this tab'}
            message={items.length === 0
              ? 'Every part is above its minimum level (or the shop is still empty at a true 0). Set a min level on each part when you add it.'
              : 'Try another tab above.'}
            actionLabel="Go to Inventory"
            onAction={() => store.resetTo('Inventory', {})}
          />
        ) : (
          filtered.map((item) => {
            const lvl = stockLevel(item);
            const rq = qtyMap[item.id] ?? suggestionQty(item);
            return (
              <NBCard key={item.id} style={{ padding: 12 }}>
                <View style={{ flexDirection: 'row', gap: 10 }}>
                  <Pressable onPress={() => store.navigate('ItemDetail', { itemId: item.id })}>
                    <ItemPhoto item={item} size={68} />
                  </Pressable>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 15, color: COLORS.black }} numberOfLines={1}>{item.name}</Text>
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>
                      {item.brand} · {item.sku} · min {item.minStockLevel}
                    </Text>
                    {item.qty <= 0 ? (
                      <Sticker text="OUT OF STOCK" variant="red" />
                    ) : (
                      <Sticker text={`ONLY ${item.qty} LEFT`} variant="purple" />
                    )}
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, marginTop: 4 }}>
                      {lvl === 'CRITICAL' ? 'Critical — reorder today' : lvl === 'OUT' ? 'Out — reorder urgently' : 'Low — reorder this week'}
                    </Text>
                  </View>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10, gap: 10 }}>
                  <View>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted }}>REORDER QTY</Text>
                    <QtyStepper value={rq} min={1} max={99999} onChange={(n) => setQtyMap((p) => ({ ...p, [item.id]: n }))} />
                  </View>
                  <View style={{ alignItems: 'flex-end' }}>
                    {store.isOwner && item.purchasePrice > 0 ? (
                      <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted }}>
                        ≈ {inr(rq * item.purchasePrice)}
                      </Text>
                    ) : null}
                    <NBButton title="🛒 REORDER" onPress={() => void openPoFor([item])} style={{ marginTop: 4 }} />
                  </View>
                </View>
              </NBCard>
            );
          })
        )}

        {filtered.length > 0 ? (
          <View style={{
            borderWidth: 3, borderColor: COLORS.black, borderRadius: 16, backgroundColor: COLORS.white, padding: 14,
            shadowColor: COLORS.black, shadowOffset: { width: 4, height: 4 }, shadowOpacity: 1, shadowRadius: 0, elevation: 3,
          }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.muted }}>
                {num(filtered.length)} items to reorder
              </Text>
              <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.muted }}>
                {store.isOwner ? `Est. ${inr(estValue)}` : 'Est. value: owner only'}
              </Text>
            </View>
            <NBButton title="GENERATE PO →" variant="black" onPress={() => void openPoFor(filtered)} textStyle={{ color: COLORS.lime }} style={{ marginTop: 10 }} />
          </View>
        ) : null}
      </View>

      <ModalSheet visible={poOpen} onClose={() => setPoOpen(false)} title="Create purchase order">
        <View style={{ gap: 10 }}>
          <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>
            {poTargets.length} part(s) · {poTargets.reduce((s, i) => s + (qtyMap[i.id] ?? suggestionQty(i)), 0)} pcs
            {store.isOwner ? ` · ≈ ${inr(poTargets.reduce((s, i) => s + (qtyMap[i.id] ?? suggestionQty(i)) * i.purchasePrice, 0))}` : ''}
          </Text>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>SUPPLIER</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Chip label="Local Purchase" selected={supplierId === ''} onPress={() => setSupplierId('')} />
            {suppliers.map((s) => (
              <Chip key={s.id} label={s.name} selected={supplierId === s.id} onPress={() => setSupplierId(s.id)} />
            ))}
          </View>
          {suppliers.length === 0 ? (
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
              No suppliers saved yet — the PO will be booked as “Local Purchase”. Add suppliers any time from the Suppliers screen.
            </Text>
          ) : null}
          <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 180 }}>
            {poTargets.map((i) => (
              <Text key={i.id} style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black, paddingVertical: 3 }}>
                {i.name} × {qtyMap[i.id] ?? suggestionQty(i)}
              </Text>
            ))}
          </ScrollView>
          <NBButton title="💬 Order on WhatsApp" variant="lime" onPress={() => openWhatsAppOrder(poTargets)} />
          <NBButton title="Create PO ✓" loading={busy} onPress={() => void confirmPO()} />
          <NBButton title="Cancel" variant="white" onPress={() => setPoOpen(false)} />
        </View>
      </ModalSheet>

      <ModalSheet visible={waOpen} onClose={() => setWaOpen(false)} title="WhatsApp order">
        <View style={{ gap: 10 }}>
          <NBInput
            label="Supplier WhatsApp number"
            value={waPhone}
            onChangeText={setWaPhone}
            keyboardType="phone-pad"
            placeholder="10-digit mobile"
            hint={normalizeWhatsAppNumber(waPhone) ? 'Number looks valid — we will open WhatsApp with it.' : '10-digit Indian mobile (we add the country code).'}
          />
          <View>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black, letterSpacing: 0.6, marginBottom: 5 }}>MESSAGE — EDIT BEFORE SENDING</Text>
            <TextInput
              value={waMessage}
              onChangeText={setWaMessage}
              multiline
              style={{
                borderWidth: 1.5, borderColor: COLORS.borderSoft, borderRadius: 14, backgroundColor: COLORS.white,
                paddingHorizontal: 14, paddingVertical: 11, minHeight: 130,
                fontFamily: F.bodyBold, fontSize: 14, color: COLORS.black,
              }}
            />
          </View>
          <NBButton title="Send order on WhatsApp →" variant="lime" onPress={() => void sendWhatsAppOrder()} />
          <NBButton title="Cancel" variant="white" onPress={() => setWaOpen(false)} />
        </View>
      </ModalSheet>
    </ScrollView>
  );
}
