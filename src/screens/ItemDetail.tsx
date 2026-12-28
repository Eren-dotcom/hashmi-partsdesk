// (4) Part Detail — big photo, fitment/position/warranty grid, location, IN/OUT.

import { useCallback, useEffect, useState } from 'react';
import { Alert, Image, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  F, ItemPhoto, ModalSheet, NBButton, NBCard, QtyStepper, ScreenHeader, Segmented, Skeleton, Sticker, SuccessCheckPop,
  ledgerReasonLabel,
} from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { adjustStock, deleteItem, getCrossReferencesForEntry, getItem, getItemLedger, getSupplier, getSupplierPricesForPart, restoreItem, searchCatalog, updateItem } from '../db';
import { dateFmt, dateTimeFmt, inr, num } from '../format';
import { locationPath, type Item, type LedgerEntry } from '../types';
import { searchInternet, speakOrNotify, type InternetSuggestion } from '../services';

export function ItemDetailScreen({ params }: { params: { itemId?: string } }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [item, setItem] = useState<Item | null>(null);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [qty, setQty] = useState(1);
  const [dir, setDir] = useState<'IN' | 'OUT'>('IN');
  const [busy, setBusy] = useState(false);
  const [webOpen, setWebOpen] = useState(false);
  const [webLoading, setWebLoading] = useState(false);
  const [webError, setWebError] = useState('');
  const [webResults, setWebResults] = useState<InternetSuggestion[]>([]);
  const [crossRefs, setCrossRefs] = useState<Array<{ id: string; name: string; brand: string; category: string; source: string; price: number; currency: string }>>([]);
  const [supplierPrices, setSupplierPrices] = useState<Array<{ supplierName: string; purchasePrice: number; sku: string; name: string; at: number }>>([]);
  useEffect(() => {
    let alive = true;
    (async () => {
      if (!item) return;
      try {
        const hits = await searchCatalog(item.sku || item.oem || item.barcode || item.name, 30);
        const merged = new Map<string, { id: string; name: string; brand: string; category: string; source: string; price: number; currency: string }>();
        hits.filter((h) => (h.category || '').toLowerCase() === (item.category || '').toLowerCase()
          && (h.brand || '').toLowerCase() !== (item.brand || '').toLowerCase())
          .slice(0, 6).forEach((h) => merged.set(h.id, { id: h.id, name: h.name, brand: h.brand, category: h.category, source: h.source, price: h.price, currency: h.currency }));
        const first = hits[0];
        if (first && ((item.sku && first.sku === item.sku) || (item.oem && first.oem === item.oem))) {
          const refs = await getCrossReferencesForEntry(first.id);
          refs.forEach((r) => merged.set(r.id, r));
        }
        if (alive) setCrossRefs(Array.from(merged.values()).slice(0, 8));
      } catch { /* sections stay hidden */ }
      if (store.isOwner) {
        try { const sp = await getSupplierPricesForPart(item.sku, item.name); if (alive) setSupplierPrices(sp); } catch { /* hidden */ }
      }
    })();
    return () => { alive = false; };
  }, [item?.id, store.isOwner]);

  const load = useCallback(async () => {
    if (!params.itemId) return;
    const it = await getItem(params.itemId);
    setItem(it);
    if (it) setLedger(await getItemLedger(it.id, 60));
  }, [params.itemId]);

  useEffect(() => { void load(); }, [load, store.version]);

  const applyStock = useCallback(async () => {
    if (!item) return;
    setBusy(true);
    try {
      await adjustStock(
        item.id, dir === 'IN' ? qty : -qty,
        dir === 'IN' ? 'STOCK_IN' : 'STOCK_OUT',
        'part_detail', item.id,
        dir === 'IN' ? 'Stock in from part detail' : 'Stock out from part detail',
        store.user?.name || 'Owner',
      );
      store.bump();
      store.toast(`Stock ${dir} ×${qty} applied — ${item.name}`);
      setPopKey((k) => k + 1);
      await load();
    } catch (e:any) {
      Alert.alert('Cannot apply', e?.message || 'Stock update failed');
    } finally {
      setBusy(false);
    }
  }, [item, dir, qty, store, load]);

  const [popKey, setPopKey] = useState(0);
  const [supplierName, setSupplierName] = useState('');
  useEffect(() => {
    if (item?.supplierId) {
      getSupplier(item.supplierId).then((s) => setSupplierName(s?.name || '')).catch(() => undefined);
    } else {
      setSupplierName('');
    }
  }, [item?.supplierId]);

  const doDelete = useCallback(() => {
    if (!item) return;
    if (!store.isOwner) { store.toast('Only the owner can delete parts'); return; }
    Alert.alert('Delete part?', `${item.name} (${item.sku}) will be removed from inventory. Past invoices keep their history.${item.qty > 0 ? ` Warning: ${item.qty} pcs in stock will also leave the counts (ledger history is kept; restore is possible from backup).` : ''}`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive',
        onPress: () => void (async () => {
          const deletedId = item.id;
          const deletedName = item.name;
          await deleteItem(deletedId, store.user?.name || 'Owner');
          store.bump();
          store.goBack();
          Alert.alert('Part deleted', `${deletedName} was removed from inventory. Changed your mind?`, [
            {
              text: 'Undo delete', onPress: () => void (async () => {
                await restoreItem(deletedId, store.user?.name || 'Owner');
                store.bump();
                store.toast('Part restored ✓');
              })(),
            },
            { text: 'Keep deleted', style: 'cancel' },
          ]);
        })(),
      },
    ]);
  }, [item, store]);

  const runWebSearch = useCallback(async () => {
    if (!item) return;
    setWebOpen(true);
    setWebLoading(true);
    setWebError('');
    setWebResults([]);
    try {
      const q = item.sku || item.oem || item.name;
      const res = await searchInternet(q);
      setWebResults(res.results);
      setWebError(res.error || '');
    } catch (e:any) {
      setWebError(e?.message || 'Internet search failed');
    } finally {
      setWebLoading(false);
    }
  }, [item]);

  const applySuggestion = useCallback(async (s: InternetSuggestion) => {
    if (!item) return;
    try {
      await updateItem(item.id, {
        name: s.title || item.name,
        brand: s.brand || item.brand,
        sellingPrice: s.price > 0 ? s.price : item.sellingPrice,
      }, store.user?.name || 'Owner');
      store.bump();
      setWebOpen(false);
      store.toast('Details updated from ' + s.source);
      await load();
    } catch (e:any) {
      store.toast(e?.message || 'Update failed');
    }
  }, [item, store, load]);

  if (!item) {
    return (
      <View style={{ flex: 1, backgroundColor: COLORS.bg, paddingTop: insets.top + 8 }}>
        <ScreenHeader title="Part Detail" onBack={store.goBack} />
        {params.itemId ? (
          <View style={{ paddingHorizontal: 16, gap: 10, paddingTop: 8 }}>
            <Skeleton height={190} />
            <Skeleton height={110} />
            <Skeleton height={110} />
          </View>
        ) : (
          <Text style={{ fontFamily: F.bodyBold, color: COLORS.muted, padding: 16 }}>No part selected.</Text>
        )}
      </View>
    );
  }

  const path = locationPath(item);
  const soldQty = ledger.filter((l) => l.reason === 'SALE').reduce((s, l) => s + Math.abs(l.delta), 0);
  const offPct = item.purchasePrice > 0 && item.sellingPrice > item.purchasePrice
    ? Math.round(((item.sellingPrice - item.purchasePrice) / item.sellingPrice) * 100)
    : 0;

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: 40 }}>
      <ScreenHeader
        title="Part Detail"
        onBack={store.goBack}
        right={store.isOwner ? (
          <Pressable
            onPress={() => store.navigate('AddPart', { mode: 'edit', itemId: item.id })}
            style={{
              minHeight: 44, paddingHorizontal: 12, borderRadius: 11, borderWidth: 3, borderColor: COLORS.black,
              backgroundColor: COLORS.white, alignItems: 'center', justifyContent: 'center',
              shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
            }}
          >
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>Edit</Text>
          </Pressable>
        ) : undefined}
      />

      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        {/* Photo */}
        <View style={{
          borderWidth: 3, borderColor: COLORS.black, borderRadius: 18, backgroundColor: COLORS.lime,
          minHeight: 230, alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
          shadowColor: COLORS.black, shadowOffset: { width: 4, height: 4 }, shadowOpacity: 1, shadowRadius: 0, elevation: 3,
        }}>
          {item.photoUri ? (
            <Image source={{ uri: item.photoUri }} style={{ width: '100%', height: 260 }} resizeMode="cover" />
          ) : (
            <View style={{ alignItems: 'center', gap: 6, padding: 24 }}>
              <ItemPhoto item={item} size={110} />
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>NO PHOTO — EDIT TO ADD ONE</Text>
            </View>
          )}
          <View style={{ position: 'absolute', top: 10, left: 10, gap: 6 }}>
            {soldQty >= 20 ? <Sticker text="★ BEST SELLER" variant="black" /> : null}
            {item.qty <= 0 ? <Sticker text="OUT OF STOCK" variant="red" /> : null}
          </View>
          <View style={{ position: 'absolute', top: 10, right: 10 }}>
            <Sticker text={`${item.qty} PCS`} variant="lime" />
          </View>
        </View>

        {/* Name / price */}
        <View>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
            <Text style={{ flex: 1, fontFamily: F.black, fontSize: 26, color: COLORS.black }}>{item.name}</Text>
            {item.qty > 0 ? <Sticker text={item.qty <= item.minStockLevel ? 'LOW STOCK' : 'IN STOCK'} variant={item.qty <= item.minStockLevel ? 'purple' : 'lime'} /> : null}
          </View>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, backgroundColor: COLORS.black, alignSelf: 'flex-start', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, marginTop: 4, color: COLORS.lime }}>
            {item.sku}{item.barcode && item.barcode !== item.sku ? ` · ${item.barcode}` : ''}
          </Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 8, flexWrap: 'wrap' }}>
            <Text style={{ fontFamily: F.black, fontSize: 28, color: COLORS.black }}>{inr(item.sellingPrice)}</Text>
            {store.isOwner && item.purchasePrice > 0 ? (
              <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.muted }}>
                cost {inr(item.purchasePrice)}{offPct > 0 ? ` · margin ${offPct}%` : ''}
              </Text>
            ) : null}
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>+ GST {item.gstRate}%{item.hsn ? ` · HSN ${item.hsn}` : ''}</Text>
          </View>
        </View>

        {/* Spec grid */}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <SpecCard label="Fitment" value={item.carFitment || '—'} sub={item.brand || 'No brand'} flex={1.3} />
          <SpecCard label="Position" value={item.bin || item.shelf || item.rack || '—'} sub={path || 'Location not set'} flex={1.3} />
          <SpecCard label="Warranty" value={item.warrantyMonths > 0 ? `${item.warrantyMonths} mo` : '—'} sub={item.category || '—'} flex={1} />
        </View>

        {(item.subCategory || (item.unit && item.unit !== 'pcs') || item.mrp > 0 || item.make || item.model || item.year || item.variantEngine) ? (
          <NBCard>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.6 }}>PART DETAILS</Text>
            {[
              ...(item.subCategory ? [['Sub-category', item.subCategory]] : []),
              ...(item.unit && item.unit !== 'pcs' ? [['Unit', item.unit]] : []),
              ...(item.mrp > 0 ? [['MRP', inr(item.mrp)]] : []),
              ...(item.make ? [['Make', item.make]] : []),
              ...(item.model ? [['Model', item.model]] : []),
              ...(item.year ? [['Year', item.year]] : []),
              ...(item.variantEngine ? [['Variant / Engine', item.variantEngine]] : []),
            ].map(([k, v]) => (
              <View key={k} style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3 }}>
                <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted }}>{k}</Text>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>{v}</Text>
              </View>
            ))}
          </NBCard>
        ) : null}

        <NBCard>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.6 }}>STOCK LOCATION</Text>
            <Pressable onPress={() => store.navigate('Transfer', { itemId: item.id })}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>Transfer →</Text>
            </Pressable>
          </View>
          <Text style={{ fontFamily: F.black, fontSize: 17, color: COLORS.black, marginTop: 4 }}>
            {path || 'Not set — edit the part to add warehouse / rack / shelf / bin'}
          </Text>
          <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
            Min level {item.minStockLevel} {item.unit || 'pcs'} · Supplier: {supplierName || (item.supplierId ? 'linked' : '—')}{item.notes ? ` · ${item.notes}` : ''}
          </Text>
        </NBCard>

        {/* Stock IN/OUT */}
        <NBCard>
          <SuccessCheckPop popKey={popKey} size={88} />
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>STOCK MOVEMENT</Text>
          <View style={{ marginTop: 8 }}>
            <Segmented
              options={[{ value: 'IN', label: '▼ STOCK IN' }, { value: 'OUT', label: '▲ STOCK OUT' }]}
              value={dir}
              onChange={setDir}
            />
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 12, gap: 10 }}>
            <QtyStepper value={qty} onChange={setQty} min={1} max={dir === 'OUT' ? item.qty : 9999} big />
            <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted }}>{item.qty} available</Text>
          </View>
          <NBButton
            title={dir === 'IN' ? `Add ${qty} to stock →` : `Remove ${qty} from stock →`}
            variant={dir === 'IN' ? 'lime' : 'black'}
            loading={busy}
            onPress={() => void applyStock()}
            style={{ marginTop: 12 }}
          />
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, marginTop: 8 }}>
            Guarded: quantity can never go negative. Every move writes a ledger entry.
          </Text>
        </NBCard>

        {/* Actions */}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <NBButton title="🛒 Add to Cart" variant="white" onPress={() => { store.addToCart(item.id, 1); store.toast(`${item.name} added to bill`); }} style={{ flex: 1 }} />
          <NBButton
            title="⚡ BILL NOW"
            disabled={item.qty <= 0}
            onPress={() => { store.addToCart(item.id, 1); store.resetTo('Billing', {}); }}
            style={{ flex: 1 }}
          />
        </View>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <NBButton title="QR Label" variant="white" onPress={() => store.navigate('Labels', { itemId: item.id })} style={{ flex: 1 }} />
          <NBButton title="🔊 Hear summary" variant="white" onPress={() => speakOrNotify(`${item.name}. ${item.sku}. ${item.qty} pieces in stock. Price ${inr(item.sellingPrice)}.`, store.lang, (m) => store.toast(m))} style={{ flex: 1 }} />
        </View>
        <NBButton title="🌐 Internet search by SKU/OEM" variant="white" onPress={() => void runWebSearch()} />
        {crossRefs.length > 0 ? (
          <NBCard style={{ gap: 6 }}>
            <Text style={{ fontFamily: F.black, fontSize: 13, color: COLORS.black }}>ALTERNATE BRANDS · CATALOG CROSS-REFERENCE</Text>
            {crossRefs.map((r) => (
              <Text key={r.id} style={{ fontFamily: F.body, fontSize: 12, color: COLORS.black }}>
                {r.brand || '—'} — {r.name}{r.price > 0 ? ` · ${r.currency || '₹'}${r.price}` : ''}{r.source ? ` · ${r.source}` : ''}
              </Text>
            ))}
          </NBCard>
        ) : null}
        {store.isOwner && supplierPrices.length > 0 ? (
          <NBCard style={{ gap: 6 }}>
            <Text style={{ fontFamily: F.black, fontSize: 13, color: COLORS.black }}>SUPPLIER PRICES PAID (PO HISTORY)</Text>
            {supplierPrices.map((sp, i) => (
              <Text key={i} style={{ fontFamily: F.body, fontSize: 12, color: COLORS.black }}>
                {sp.supplierName} · {inr(sp.purchasePrice)} · {dateFmt(sp.at)}
              </Text>
            ))}
          </NBCard>
        ) : null}
        {store.isOwner ? (
          <NBButton title="🗑 Delete part" variant="black" onPress={doDelete} />
        ) : (
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, textAlign: 'center' }}>
            Staff role: delete is owner-only, purchase price hidden.
          </Text>
        )}

        {/* Ledger history */}
        <View>
          <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black, marginBottom: 8 }}>Stock ledger history</Text>
          {ledger.length === 0 ? (
            <Text style={{ fontFamily: F.body, color: COLORS.muted }}>No movements yet.</Text>
          ) : (
            <NBCard style={{ padding: 6 }}>
              {ledger.map((l, i) => (
                <View key={l.id} style={{
                  flexDirection: 'row', gap: 8, paddingVertical: 7, paddingHorizontal: 6, alignItems: 'center',
                  borderBottomWidth: i < ledger.length - 1 ? 2 : 0, borderBottomColor: COLORS.borderSoft,
                }}>
                  <Text style={{
                    fontFamily: F.bodyBlack, fontSize: 12, minWidth: 56,
                    color: l.delta >= 0 ? COLORS.purple : COLORS.red,
                  }}>
                    {l.delta > 0 ? '+' : ''}{l.delta}
                  </Text>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>{ledgerReasonLabel(l.reason)}</Text>
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                      {l.note || '—'} · {dateTimeFmt(l.createdAt)} · {l.createdBy || ''}
                    </Text>
                  </View>
                  <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted }}>→ {l.qtyAfter}</Text>
                </View>
              ))}
            </NBCard>
          )}
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, marginTop: 8 }}>
            {num(soldQty)} pcs sold in recorded history · added {dateFmt(item.createdAt)}
          </Text>
        </View>
      </View>

      {/* Internet results */}
      <ModalSheet visible={webOpen} onClose={() => setWebOpen(false)} title="Internet results">
        {webLoading ? (
          <Text style={{ fontFamily: F.bodyBold, color: COLORS.muted, paddingVertical: 14 }}>Searching the internet for “{item.sku || item.name}”…</Text>
        ) : webError ? (
          <View style={{ gap: 8, paddingVertical: 6 }}>
            <Text style={{ fontFamily: F.bodyBold, fontSize: 14, color: COLORS.red }}>{webError}</Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>Nothing was auto-filled. Edit the part manually instead.</Text>
          </View>
        ) : (
          <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 420 }}>
            {webResults.map((s, i) => (
              <Pressable key={i} onPress={() => void applySuggestion(s)} style={{ marginBottom: 10 }}>
                <NBCard style={{ padding: 12 }}>
                  <Sticker text={s.source.toUpperCase()} variant="purple" />
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 15, color: COLORS.black, marginTop: 8 }}>{s.title}</Text>
                  <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
                    {s.brand ? `${s.brand} · ` : ''}{s.price > 0 ? inr(s.price) : 'price not listed'}
                  </Text>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple, marginTop: 4 }}>Tap to apply name/brand/price →</Text>
                </NBCard>
              </Pressable>
            ))}
          </ScrollView>
        )}
      </ModalSheet>
    </ScrollView>
  );
}

function SpecCard({ label, value, sub, flex }: { label: string; value: string; sub?: string; flex: number }) {
  return (
    <View style={{
      flex, borderWidth: 3, borderColor: COLORS.black, borderRadius: 14, backgroundColor: COLORS.white, padding: 10,
      shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
    }}>
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.6 }}>{label.toUpperCase()}</Text>
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black, marginTop: 3 }} numberOfLines={2}>{value}</Text>
      {sub ? <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }} numberOfLines={1}>{sub}</Text> : null}
    </View>
  );
}
