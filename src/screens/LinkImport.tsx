// Paste-a-product-link import (Addendum 5 §1).
// Fetches PUBLIC page metadata only (see linkfetch/linkparse): robots.txt is
// checked first, rate limits are enforced + shown, and any block (403/429/
// captcha/login/JS shell) becomes an honest failure with browser + manual
// fallbacks. Nothing saves without the Review tap; both "Add to Inventory"
// (part + stock-IN ledger movement) and "Save to catalog only" are explicit.

import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, Linking, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { F, NBButton, NBCard, NBInput, ScreenHeader, Segmented, Sticker } from '../components';
import { CategoryBadge } from '../art';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { addItem, upsertCatalogEntry } from '../db';
import { fetchImageToFile } from '../services';
import { fetchProductLink, linkRateStatus, LinkFetchError } from '../linkfetch';
import type { LinkMetadata } from '../linkparse';
import { dateTimeFmt, parseMoney, parseQty } from '../format';

interface Review {
  name: string; brand: string; oem: string; sku: string; category: string;
  fitment: string; price: string; priceKind: 'MRP' | 'COST';
  qty: string; warehouse: string;
}

const emptyReview = (): Review => ({
  name: '', brand: '', oem: '', sku: '', category: '', fitment: '',
  price: '', priceKind: 'MRP', qty: '1', warehouse: 'Main Shop',
});

export function LinkImportScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [url, setUrl] = useState('');
  const [phase, setPhase] = useState<'idle' | 'fetching' | 'done' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState('');
  const [errorCode, setErrorCode] = useState('');
  const [waitSec, setWaitSec] = useState(0);
  const [meta, setMeta] = useState<LinkMetadata | null>(null);
  const [fetchedAt, setFetchedAt] = useState(0);
  const [review, setReview] = useState<Review>(emptyReview());
  const [busy, setBusy] = useState(false);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopTick = () => { if (tickRef.current) { clearInterval(tickRef.current); tickRef.current = null; } };
  useEffect(() => stopTick, []);

  const startCountdown = useCallback(async (forUrl: string) => {
    stopTick();
    const update = async () => {
      const st = await linkRateStatus(forUrl).catch(() => null);
      const sec = st ? Math.ceil(st.waitMs / 1000) : 0;
      setWaitSec(sec);
      if (sec <= 0) stopTick();
    };
    await update();
    tickRef.current = setInterval(() => { void update(); }, 500);
  }, []);

  const doFetch = useCallback(async () => {
    const target = url.trim();
    if (!target) { Alert.alert('Paste a product link first', 'Copy the full URL from Boodmo, Moglix, IndiaMART, Amazon or any supplier page.'); return; }
    setPhase('fetching');
    setErrorMsg('');
    setMeta(null);
    try {
      const res = await fetchProductLink(target);
      setMeta(res.metadata);
      setFetchedAt(res.fetchedAt);
      setReview({
        ...emptyReview(),
        name: res.metadata.name || '',
        brand: res.metadata.brand || '',
        oem: res.metadata.oem || res.metadata.mpn || '',
        sku: res.metadata.sku || res.metadata.gtin || '',
        category: res.metadata.category || '',
        price: res.metadata.price ? String(res.metadata.price) : '',
      });
      setPhase('done');
      if (!res.metadata.name) {
        Alert.alert('Page fetched, but no product name found', 'The page metadata had no name — type it in Review (Hashmi never invents one).');
      }
    } catch (e: any) {
      const code = e instanceof LinkFetchError ? e.code : 'NETWORK';
      setErrorCode(code);
      setErrorMsg(e?.message || 'Fetch failed — open the link in your browser or enter the part manually.');
      setPhase('error');
      if (code === 'RATE') void startCountdown(target);
    }
  }, [url, startCountdown]);

  const catalogInput = useCallback(async (photoLocal: string) => {
    if (!meta) return;
    await upsertCatalogEntry({
      code: meta.gtin || review.sku || review.oem,
      oem: review.oem.trim(), sku: review.sku.trim(),
      name: review.name.trim(), brand: review.brand.trim(),
      category: review.category.trim(), fitment: review.fitment.trim(),
      imageUrl: meta.image || '', imageLocal: photoLocal,
      price: parseMoney(review.price), currency: meta.currency || '',
      description: meta.description || '',
      source: `link:${meta.domain}`, sourceUrl: url.trim(),
      fetchedAt: fetchedAt || Date.now(),
    }, store.user?.name || 'Owner');
  }, [meta, review, url, fetchedAt, store]);

  const saveToInventory = useCallback(async () => {
    if (!meta) return;
    if (!review.name.trim()) { Alert.alert('Part name needed', 'Type the part name — it is required and never invented.'); return; }
    setBusy(true);
    try {
      const price = parseMoney(review.price);
      const photoUri = meta.image ? (await fetchImageToFile(meta.image).catch(() => null)) || '' : '';
      const notesParts = [`Imported from ${meta.domain}`, `Source: ${url.trim()}`];
      if (meta.gtin) notesParts.push(`GTIN: ${meta.gtin}`);
      if (meta.description) notesParts.push(`Description: ${meta.description.slice(0, 400)}`);
      const item = await addItem({
        name: review.name.trim(),
        sku: review.sku.trim() || meta.gtin || review.oem.trim(),
        oem: review.oem.trim(),
        barcode: meta.gtin || review.sku.trim(),
        brand: review.brand.trim(),
        category: review.category.trim(),
        carFitment: review.fitment.trim(),
        purchasePrice: review.priceKind === 'COST' ? price : 0,
        // Bug 13: an MRP/list figure is NEVER a selling price. MRP-kind
        // goes to the mrp field only; sellingPrice stays 0 until set
        // explicitly in Part Detail — billing can never charge list price
        // by accident (the 1240-showing-1648 leak).
        sellingPrice: 0,
        mrp: review.priceKind === 'MRP' ? price : 0,
        gstRate: 0, hsn: '', warrantyMonths: 0,
        warehouse: review.warehouse.trim() || 'Main Shop',
        rack: '', shelf: '', bin: '', minStockLevel: 5,
        photoUri, notes: notesParts.join(' · '),
      }, Math.max(0, parseQty(review.qty)), store.user?.name || 'Owner');
      await catalogInput(photoUri).catch(() => undefined);
      store.bump();
      store.toast(`Added ${item.name} · Stock IN ×${Math.max(0, parseQty(review.qty))} recorded`);
      store.navigate('ItemDetail', { itemId: item.id });
    } catch (e: any) {
      Alert.alert('Could not add part', e?.message || 'Try again');
    } finally {
      setBusy(false);
    }
  }, [meta, review, url, catalogInput, store]);

  const saveCatalogOnly = useCallback(async () => {
    if (!meta) return;
    if (!review.name.trim()) { Alert.alert('Part name needed', 'Type the part name — catalog entries need a real name.'); return; }
    setBusy(true);
    try {
      const photoLocal = meta.image ? (await fetchImageToFile(meta.image).catch(() => null)) || '' : '';
      await catalogInput(photoLocal);
      store.bump();
      store.toast('✓ Saved to catalog — open Catalog or search Inventory to see it');
      setMeta(null);
      setReview(emptyReview());
      setPhase('idle');
    } catch (e: any) {
      Alert.alert('Could not save to catalog', e?.message || 'Try again');
    } finally {
      setBusy(false);
    }
  }, [meta, review, catalogInput, store]);

  const manualEntry = useCallback(() => {
    const notes = [
      url.trim() ? `Source link: ${url.trim()}` : '',
      meta?.description ? `Description: ${meta.description.slice(0, 300)}` : '',
      meta?.gtin ? `GTIN: ${meta.gtin}` : '',
    ].filter(Boolean).join(' · ');
    store.navigate('AddPart', {
      lookupDraft: {
        name: meta?.name || review.name || '',
        brand: meta?.brand || review.brand || '',
        category: meta?.category || review.category || '',
        oem: meta?.oem || meta?.mpn || review.oem || '',
        sku: meta?.sku || meta?.gtin || review.sku || '',
        price: meta?.price,
        imageUrl: meta?.image,
        notes,
      },
      lookupCode: meta?.gtin || meta?.sku || '',
    });
  }, [url, meta, review, store]);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 86 }}>
      <ScreenHeader
        title="Import from link"
        subtitle="Paste any supplier product URL — public metadata only"
        onBack={() => store.goBack()}
        badge={<Sticker text="LINK" variant="lime" />}
      />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <NBCard style={{ gap: 8 }}>
          <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
            Boodmo, Moglix, IndiaMART, Amazon or any supplier page. Hashmi checks the
            site's robots.txt first, fetches once with an honest “Hashmi” user-agent,
            and reads only public metadata (JSON-LD / OpenGraph / Twitter cards).
            No logins, no cookies, no captcha bypass — blocked sites get an honest
            message plus browser/manual fallbacks.
          </Text>
          <NBInput
            label="Product link"
            value={url}
            onChangeText={(v) => { setUrl(v); if (phase === 'error') setPhase('idle'); }}
            placeholder="https://…"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
          <NBButton
            title={phase === 'fetching' ? 'Checking robots.txt + fetching…' : waitSec > 0 ? `Wait ${waitSec}s (rate limit)` : 'Fetch product details'}
            variant="lime"
            loading={phase === 'fetching'}
            disabled={waitSec > 0}
            onPress={() => void doFetch()}
            style={{ minHeight: 54 }}
          />
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
            Rate limits: ≥3s between fetches · ≥30s between fetches to the same site (or its robots Crawl-delay if higher).
          </Text>
          {phase === 'fetching' ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <ActivityIndicator size="small" color={COLORS.purple} />
              <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>robots.txt → page → metadata parse (max ~10s)</Text>
            </View>
          ) : null}
        </NBCard>

        {phase === 'error' ? (
          <NBCard style={{ gap: 8 }}>
            <Sticker text={errorCode === 'ROBOTS' ? 'ROBOTS.TXT — STOPPED' : errorCode === 'RATE' ? 'RATE LIMITED' : 'COULD NOT FETCH'} variant="black" />
            <Text style={{ fontFamily: F.body, fontSize: 13, color: COLORS.black }}>{errorMsg}</Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <NBButton title="🌐 Open in browser" variant="white" onPress={() => { const u = url.trim(); if (/^https?:\/\//i.test(u)) void Linking.openURL(u); else store.toast('Only http/https links can be opened here'); }} style={{ flex: 1 }} />
              <NBButton title="✎ Manual entry" variant="lime" onPress={manualEntry} style={{ flex: 1 }} />
            </View>
          </NBCard>
        ) : null}

        {meta && phase === 'done' ? (
          <>
            <NBCard style={{ gap: 8 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Sticker text={`SOURCE · ${meta.domain.toUpperCase()}`} variant="purple" />
              </View>
              <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
                {meta.image ? (
                  <Image source={{ uri: meta.image }} style={{ width: 76, height: 76, borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 12, backgroundColor: COLORS.bg }} resizeMode="cover" />
                ) : (
                  <CategoryBadge category={meta.category || 'PART'} size={76} />
                )}
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }} numberOfLines={3}>
                    {meta.name || 'No product name in page metadata — type it below'}
                  </Text>
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                    Name from: {meta.nameSource || '—'}{'\n'}
                    {meta.brand ? `Brand: ${meta.brand}\n` : ''}
                    {meta.gtin ? `GTIN: ${meta.gtin}\n` : ''}
                    {meta.price ? `Price: ${meta.currency ? `${meta.currency} ` : '₹'}${meta.price}\n` : ''}
                    {`${meta.images.length} image URL(s) found · `}{meta.canonical ? 'canonical recorded' : 'no canonical'}
                  </Text>
                </View>
              </View>
              {meta.oemConfidenceNote ? <Sticker text="OEM FROM TITLE · LOW CONFIDENCE" variant="black" /> : null}
              {meta.description ? (
                <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }} numberOfLines={4}>
                  {meta.description}
                </Text>
              ) : null}
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>Source URL: {meta.sourceUrl}</Text>
            </NBCard>

            <NBCard style={{ gap: 10 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>REVIEW & SAVE</Text>
                <Sticker text="EDITABLE" variant="lime" />
              </View>
              <NBInput label="Part name *" value={review.name} onChangeText={(v) => setReview({ ...review, name: v })} placeholder="Required — from the page, or type it" />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}><NBInput label="Brand" value={review.brand} onChangeText={(v) => setReview({ ...review, brand: v })} /></View>
                <View style={{ flex: 1 }}><NBInput label="Category" value={review.category} onChangeText={(v) => setReview({ ...review, category: v })} placeholder="Only if stated" /></View>
              </View>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <NBInput label="OEM / MPN" value={review.oem} onChangeText={(v) => setReview({ ...review, oem: v })} autoCapitalize="characters" hint={meta.oemConfidenceNote || undefined} />
                </View>
                <View style={{ flex: 1 }}><NBInput label="SKU / GTIN" value={review.sku} onChangeText={(v) => setReview({ ...review, sku: v })} autoCapitalize="characters" /></View>
              </View>
              <NBInput label="Fitment (cars)" value={review.fitment} onChangeText={(v) => setReview({ ...review, fitment: v })} placeholder="Only if the page stated it" />
              <View>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black, letterSpacing: 0.6, marginBottom: 4 }}>PRICE IS THE PAGE'S…</Text>
                <Segmented options={[{ value: 'MRP', label: 'MRP (list price)' }, { value: 'COST', label: 'Cost (purchase)' }]} value={review.priceKind} onChange={(v) => setReview({ ...review, priceKind: v })} />
                <NBInput label="Price ₹" value={review.price} onChangeText={(v) => setReview({ ...review, price: v })} keyboardType="decimal-pad" placeholder={meta.price ? String(meta.price) : '0'} style={{ marginTop: 8 }} />
              </View>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <NBInput label="Qty (stock IN)" value={review.qty} onChangeText={(v) => setReview({ ...review, qty: v })} keyboardType="number-pad" placeholder="1" />
                </View>
                <View style={{ flex: 1 }}>
                  <NBInput label="Warehouse" value={review.warehouse} onChangeText={(v) => setReview({ ...review, warehouse: v })} />
                </View>
              </View>
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                The page photo downloads into the part on save (best-effort) and the
                remote URL is kept in the catalog. Page prices go stale — re-check before ordering big.
              </Text>
              <NBButton title={`＋ ADD TO INVENTORY · STOCK IN ×${Math.max(0, parseQty(review.qty)) || 0}`} loading={busy} onPress={() => void saveToInventory()} style={{ minHeight: 56 }} />
              <NBButton title="Save to catalog only" variant="white" loading={busy} onPress={() => void saveCatalogOnly()} />
              <Pressable onPress={() => { setMeta(null); setPhase('idle'); setReview(emptyReview()); }} style={{ alignSelf: 'center', padding: 6 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.red }}>Discard this fetch ✕</Text>
              </Pressable>
            </NBCard>
          </>
        ) : null}

        <Pressable onPress={() => store.navigate('Catalog', {})} style={{ alignSelf: 'center', padding: 8 }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>Open part catalog →</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}
