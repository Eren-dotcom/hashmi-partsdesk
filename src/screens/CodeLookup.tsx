// Unknown-code fetch waterfall sheet — local → payload → barcode APIs → web
// → label OCR → manual. Nothing saves without an explicit tap in Review.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, Linking, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { F, NBButton, NBCard, NBInput, ScreenHeader, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { addItem, upsertCatalogEntry } from '../db';
import { fetchImageToFile } from '../services';
import { CategoryBadge } from '../art';
import {
  buildManualDraft, dequeueLookupCode, ocrLabelPhoto, processLookupQueue, recordCodeMapping,
  runWaterfall, saveCandidateToCatalog, searchLinks,
  type LookupCandidate, type LookupOutcome, type LookupStepResult, type StepKey,
} from '../lookup';
import { dateFmt, inr, parseMoney, parseQty, splitCodeTokens, tokenKindLabel, type CodeTokenKind } from '../format';
import { generateSku } from '../semantic';
import type { Item } from '../types';

const STEP_LABELS: Record<StepKey, string> = {
  local: 'Your inventory',
  catalogue: 'Offline catalogue',
  catalog: 'Part catalog (saved knowledge)',
  cache: 'Saved cache',
  payload: 'Code payload (QR / GS1)',
  openfoodfacts: 'Open Products Facts',
  upcitemdb: 'UPCitemdb (free plan)',
  opengtin: 'No free source left',
  web: 'Web links (browser, manual)',
};
const STEP_ORDER: StepKey[] = ['local', 'catalogue', 'catalog', 'cache', 'payload', 'openfoodfacts', 'upcitemdb', 'opengtin', 'web'];
const pendingSteps = (): LookupStepResult[] => STEP_ORDER.map((step) => ({ step, status: 'pending' }));

interface ReviewState {
  name: string; brand: string; category: string; fitment: string; oem: string;
  sku: string; barcode: string; price: string; notes: string;
  mrp: string; hsn: string; unit: string; subCategory: string;
  warehouse: string; rack: string; shelf: string; bin: string;
  locationReason?: string;
  make: string; model: string; year: string;
  imageUrl?: string; localImageUri?: string; sourceLabel: string;
}

export function CodeLookupScreen({ params }: { params: { code?: string } }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const code = (params.code || '').trim();

  const [steps, setSteps] = useState<LookupStepResult[]>(pendingSteps);
  const [candidates, setCandidates] = useState<LookupCandidate[]>([]);
  const [localItem, setLocalItem] = useState<Item | null>(null);
  const [localSiblings, setLocalSiblings] = useState<Item[] | null>(null);
  const [running, setRunning] = useState(false);
  const [ranOnce, setRanOnce] = useState(false);
  const [fromCacheAt, setFromCacheAt] = useState<number | null>(null);
  const [ocrRaw, setOcrRaw] = useState('');
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrError, setOcrError] = useState('');
  const [review, setReview] = useState<ReviewState | null>(null);
  const [qtyStr, setQtyStr] = useState('1');
  const [saving, setSaving] = useState(false);
  // Multi-code scans ("29932596 28860010690") split into labelled,
  // separately-searchable token fields. The raw combined string is NEVER
  // searched as one code and NEVER saved into SKU/OEM/barcode as one value.
  const [tokenText, setTokenText] = useState(code);
  const [tokenKinds, setTokenKinds] = useState<Record<string, CodeTokenKind>>({});
  const tokens = useMemo(() => splitCodeTokens(tokenText), [tokenText]);
  const kindOf = useCallback((t: string): CodeTokenKind => tokenKinds[t] || splitCodeTokens(t)[0]?.kind || 'sku', [tokenKinds]);
  const oemToken = tokens.find((t) => kindOf(t.token) === 'oem')?.token || '';
  const barcodeToken = tokens.find((t) => kindOf(t.token) === 'barcode')?.token || '';
  const skuToken = tokens.find((t) => kindOf(t.token) === 'sku')?.token || '';
  const [searchCode, setSearchCode] = useState(() => splitCodeTokens(code)[0]?.token || code);
  const searchKind = kindOf(searchCode);

  const cancelledRef = useRef(false);
  const outcomeRef = useRef<LookupOutcome | null>(null);
  const navTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    cancelledRef.current = false;
    return () => {
      cancelledRef.current = true;
      if (navTimerRef.current) clearTimeout(navTimerRef.current);
    };
  }, []);

  const upsertStep = useCallback((next: LookupStepResult) => {
    setSteps((prev) => {
      const idx = prev.findIndex((s) => s.step === next.step);
      if (idx < 0) return [...prev, next];
      const copy = [...prev];
      copy[idx] = next;
      return copy;
    });
  }, []);

  const run = useCallback(async (ignoreCache = false) => {
    if (!searchCode) return;
    cancelledRef.current = false;
    setRunning(true);
    setRanOnce(true);
    setSteps(pendingSteps());
    setCandidates([]);
    setLocalItem(null);
    setLocalSiblings(null);
    setFromCacheAt(null);
    const outcome = await runWaterfall(searchCode, {
      ignoreCache,
      catalogueFilters: store.catalogueFilters,
      isCancelled: () => cancelledRef.current,
      onStep: upsertStep,
    }).catch(() => null);
    if (cancelledRef.current || !outcome) { setRunning(false); return; }
    outcomeRef.current = outcome;
    setCandidates(outcome.candidates);
    if (outcome.fromCache && outcome.cachedAt) setFromCacheAt(outcome.cachedAt);
    setRunning(false);
    if (outcome.localItem) {
      setLocalItem(outcome.localItem);
      if (outcome.localSiblings && outcome.localSiblings.length > 1) {
        // A12: several parts share this code — show the chooser card below
        // and do NOT auto-open the first twin.
        setLocalSiblings(outcome.localSiblings);
        store.toast('Multiple parts share this code — pick the right one');
      } else {
        store.toast(`Found in your inventory — ${outcome.localItem.name}`);
        navTimerRef.current = setTimeout(() => {
          if (!cancelledRef.current) store.navigate('ItemDetail', { itemId: outcome.localItem!.id });
        }, 750);
      }
    }
  }, [searchCode, store, upsertStep]);

  useEffect(() => { void run(false); }, [run]);

  const cancelRun = () => {
    cancelledRef.current = true;
    setRunning(false);
    setSteps((prev) => prev.map((s) => (s.status === 'running' ? { ...s, status: 'skipped' as const, detail: 'Cancelled by you' } : s)));
  };

  const notesFor = (c: LookupCandidate): string => {
    const p = outcomeRef.current?.parsed;
    const parts: string[] = [];
    const batch = c.batch || p?.batch; const expiry = c.expiry || p?.expiry;
    const serial = c.serial || p?.serial; const gtin = c.gtin || p?.gtin;
    if (batch) parts.push(`Batch/Lot: ${batch}`);
    if (expiry) parts.push(`Expiry: ${expiry}`);
    if (serial) parts.push(`Serial: ${serial}`);
    if (gtin) parts.push(`GTIN: ${gtin}`);
    if (c.sscc || p?.sscc) parts.push(`SSCC: ${c.sscc || p?.sscc}`);
    if (c.orderNo || p?.orderNo) parts.push(`Order: ${c.orderNo || p?.orderNo}`);
    parts.push(`Lookup source: ${c.source}${c.sourceDetail ? ` (${c.sourceDetail})` : ''}`);
    return parts.join(' · ');
  };

  const applyCandidate = useCallback(async (c: LookupCandidate) => {
    const p = outcomeRef.current?.parsed;
    const next: ReviewState = {
      name: c.name || '',
      brand: c.brand || '',
      category: c.category || '',
      fitment: c.fitment || '',
      oem: c.oem || oemToken,
      sku: c.sku || skuToken || searchCode || generateSku(c, searchCode),
      barcode: c.gtin || barcodeToken || (searchKind === 'barcode' ? searchCode : ''),
      price: c.price ? String(c.price) : '',
      mrp: c.mrp ? String(c.mrp) : '',
      hsn: c.hsn || '',
      unit: c.unit || '',
      subCategory: c.subCategory || '',
      warehouse: c.warehouse || '',
      rack: c.rack || '', shelf: c.shelf || '', bin: c.bin || '',
      locationReason: c.locationReason,
      make: c.make || '', model: c.model || '', year: c.year || '',
      notes: notesFor(c),
      imageUrl: c.imageUrl,
      sourceLabel: `${c.source}${c.sourceDetail ? ` · ${c.sourceDetail}` : ''} · ${c.confidence} confidence`,
    };
    setReview(next);
    if (p?.qty) setQtyStr(String(p.qty));
    let downloadedLocal = '';
    if (c.imageUrl) {
      const local = await fetchImageToFile(c.imageUrl).catch(() => null);
      if (local) downloadedLocal = local;
      if (local && !cancelledRef.current) {
        setReview((prev) => (prev ? { ...prev, localImageUri: local } : prev));
      }
    }
    // Addendum 5 §4: an explicit Apply saves the candidate into the catalog
    // so the next scan/search of this code/OEM hits offline (source kept).
    if (c.source !== 'Catalog') {
      await saveCandidateToCatalog(c, {
        fallbackCode: searchCode,
        user: store.user?.name || 'Owner',
        imageLocal: downloadedLocal,
      }).catch(() => undefined);
    }
  }, [searchCode, searchKind, oemToken, skuToken, barcodeToken, code, store]);

  const editCandidate = useCallback((c: LookupCandidate) => {
    cancelledRef.current = true;
    const draft = buildManualDraft(outcomeRef.current, c);
    if (!draft.notes) draft.notes = notesFor(c);
    // Tokens land in their OWN fields — never one combined string.
    draft.oem = draft.oem || oemToken || undefined;
    draft.barcode = draft.barcode || barcodeToken || undefined;
    draft.sku = skuToken || draft.sku || searchCode || undefined;
    store.navigate('AddPart', { lookupDraft: draft, lookupCode: searchCode });
  }, [searchCode, oemToken, barcodeToken, skuToken, code, store]);

  const manualEntry = useCallback(() => {
    cancelledRef.current = true;
    const draft = buildManualDraft(outcomeRef.current);
    // Manual fallback prefilled with tokens in CORRECT separate fields.
    draft.oem = draft.oem || oemToken || undefined;
    draft.barcode = draft.barcode || barcodeToken || undefined;
    draft.sku = skuToken || draft.sku || searchCode || undefined;
    store.navigate('AddPart', { lookupDraft: draft, lookupCode: searchCode });
  }, [searchCode, oemToken, barcodeToken, skuToken, code, store]);

  const runOcr = useCallback(async (source: 'camera' | 'gallery') => {
    setOcrBusy(true);
    setOcrError('');
    try {
      const { candidate, rawText } = await ocrLabelPhoto(source, searchCode);
      if (cancelledRef.current) return;
      setOcrRaw(rawText);
      setCandidates((prev) => [...prev, candidate]);
      store.toast('Label read — review the OCR candidate before saving');
    } catch (e: any) {
      if (e?.message !== 'NO_PHOTO') {
        setOcrError(e?.message || 'Label OCR failed — type the label details manually below.');
      }
    } finally {
      setOcrBusy(false);
    }
  }, [code, store]);

  const saveFromReview = useCallback(async () => {
    if (!review) return;
    if (!review.name.trim()) {
      Alert.alert('Part name needed', 'Type the part name in Review — Hashmi never invents one.');
      return;
    }
    const qty = Math.max(0, parseQty(qtyStr));
    setSaving(true);
    try {
      let photoUri = review.localImageUri || '';
      if (!photoUri && review.imageUrl) {
        photoUri = (await fetchImageToFile(review.imageUrl).catch(() => null)) || '';
      }
      const item = await addItem({
        name: review.name.trim(),
        sku: review.sku.trim() || skuToken || searchCode || generateSku({ oem: review.oem, barcode: review.barcode, name: review.name }),
        oem: review.oem.trim() || oemToken,
        barcode: review.barcode.trim() || barcodeToken || (searchKind === 'barcode' ? searchCode : ''),
        brand: review.brand.trim(),
        category: review.category.trim(),
        carFitment: review.fitment.trim(),
        purchasePrice: 0,
        sellingPrice: parseMoney(review.price),
        gstRate: 0,
        hsn: review.hsn.trim(),
        warrantyMonths: 0,
        warehouse: review.warehouse.trim() || 'Main Shop',
        rack: review.rack.trim(), shelf: review.shelf.trim(), bin: review.bin.trim(),
        mrp: parseMoney(review.mrp), unit: review.unit.trim() || 'pcs',
        subCategory: review.subCategory.trim(),
        make: review.make.trim(), model: review.model.trim(), year: review.year.trim(),
        minStockLevel: 5,
        photoUri,
        notes: review.notes,
      }, qty, store.user?.name || 'Owner');
      await recordCodeMapping(searchCode, item.id).catch(() => undefined);
      if (review.sku.trim()) await recordCodeMapping(review.sku.trim(), item.id).catch(() => undefined);
      if (review.barcode.trim()) await recordCodeMapping(review.barcode.trim(), item.id).catch(() => undefined);
      // Barcode learning: the saved item's barcode always becomes a learned
      // scan alias, so the next scan of this barcode resolves instantly local-first.
      if (item.barcode && item.barcode !== review.barcode.trim()) await recordCodeMapping(item.barcode, item.id).catch(() => undefined);
      await dequeueLookupCode(searchCode).catch(() => undefined);
      // Keep the catalog in sync with what the user just confirmed/edited.
      await upsertCatalogEntry({
        code: review.barcode.trim() || barcodeToken || searchCode,
        oem: review.oem.trim() || oemToken, sku: review.sku.trim() || skuToken || searchCode,
        name: item.name, brand: review.brand.trim(), category: review.category.trim(),
        fitment: review.fitment.trim(), imageUrl: review.imageUrl || '', imageLocal: photoUri,
        price: parseMoney(review.price), source: `lookup:${review.sourceLabel.split('·')[0].trim()}`,
        sourceUrl: searchCode, fetchedAt: Date.now(),
      }, store.user?.name || 'Owner').catch(() => undefined);
      store.bump();
      cancelledRef.current = true;
      store.toast(`Added ${item.name} · Stock IN ×${qty} recorded`);
      store.navigate('ItemDetail', { itemId: item.id });
    } catch (e: any) {
      Alert.alert('Could not add part', e?.message || 'Try again');
    } finally {
      setSaving(false);
    }
  }, [review, qtyStr, searchCode, searchKind, oemToken, barcodeToken, skuToken, code, store]);

  const retryQueued = useCallback(async () => {
    const res = await processLookupQueue().catch(() => ({ resolved: 0, remaining: 0 }));
    if (res.resolved > 0) {
      store.toast(`Lookup refreshed from cloud of sources (${res.resolved} resolved)`);
      void run(false);
    } else {
      store.toast(res.remaining > 0 ? 'Still queued — check connection, then retry' : 'Nothing queued');
    }
  }, [run, store]);

  const wentOffline = steps.some((s) => s.status === 'offline');

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 86 }}>
      <ScreenHeader
        title="Fetching details…"
        subtitle={searchCode ? `Searching: ${searchCode.length > 42 ? `${searchCode.slice(0, 42)}…` : searchCode}${tokens.length > 1 ? ` · ${tokens.length} codes in this scan — pick one below` : ''}` : 'No code given'}
        onBack={() => { cancelledRef.current = true; store.goBack(); }}
        badge={<Sticker text={running ? 'SEARCHING' : fromCacheAt ? 'CACHED' : 'LOOKUP'} variant={running ? 'purple' : 'lime'} />}
      />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        {!searchCode ? (
          <NBCard>
            <Text style={{ fontFamily: F.bodyBold, fontSize: 14, color: COLORS.black }}>
              No code was passed to this lookup. Scan a barcode/QR or type a code in the scanner.
            </Text>
            <NBButton title="← Back to scanner flows" variant="white" onPress={() => store.goBack()} style={{ marginTop: 10 }} />
          </NBCard>
        ) : null}

        {/* Token fields — split, labelled, separately searchable */}
        {tokens.length > 1 ? (
          <NBCard>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>That scan has {tokens.length} codes — search each one separately</Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, marginTop: 4 }}>
              💡 <Text style={{ fontFamily: F.bodyBlack }}>Part Number / OEM</Text> (e.g. 29932596) is the manufacturer&apos;s own number for this exact part.
              <Text style={{ fontFamily: F.bodyBlack }}> Barcode / EAN-UPC</Text> (e.g. 28860010690) is the retail code printed on the box. SKU is your shop&apos;s own code.
              We guessed each type from its length — tap a type if we guessed wrong, then search that code.
            </Text>
            {tokens.map((t) => {
              const k = kindOf(t.token);
              const active = searchCode === t.token;
              return (
                <View key={t.token} style={{ marginTop: 12, borderWidth: active ? 3 : 0, borderColor: COLORS.borderSoft, borderRadius: 12, padding: active ? 8 : 0 }}>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.6 }}>
                    {tokenKindLabel(k)}{active ? ' · SEARCHING THIS ONE NOW' : ''}
                  </Text>
                  <NBInput value={t.token} onChangeText={(v) => setTokenText(tokens.map((x) => (x.token === t.token ? v : x.token)).join(' '))} autoCapitalize="characters" />
                  <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                    {(['oem', 'barcode', 'sku'] as CodeTokenKind[]).map((kk) => (
                      <Pressable
                        key={kk}
                        onPress={() => setTokenKinds((prev) => ({ ...prev, [t.token]: kk }))}
                        hitSlop={{ top: 2, bottom: 2, left: 2, right: 2 }}
                        android_ripple={{ color: 'rgba(10,10,10,0.14)' }}
                        accessibilityRole="button" accessibilityLabel={tokenKindLabel(kk)} accessibilityState={{ selected: k === kk }}
                        style={{
                          paddingHorizontal: 10, minHeight: 44, justifyContent: 'center', borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 10,
                          backgroundColor: k === kk ? COLORS.lime : COLORS.white,
                        }}
                      >
                        <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>{tokenKindLabel(kk)}</Text>
                      </Pressable>
                    ))}
                  </View>
                  {!active ? (
                    <NBButton title="Search this code →" variant="lime" onPress={() => setSearchCode(t.token)} style={{ marginTop: 8, paddingVertical: 9, minHeight: 44 }} />
                  ) : null}
                </View>
              );
            })}
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, marginTop: 10 }}>
              When you save, each code goes into its OWN field (OEM vs barcode vs SKU) — the combined scan string is never stored as one code.
            </Text>
          </NBCard>
        ) : null}

        {/* Waterfall steps */}
        <NBCard style={{ gap: 2 }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>LOOKING UP</Text>
          {STEP_ORDER.filter((key) => {
            // Bug 12: minimal sheet — while the offline catalogue is
            // checking (or matched), ONLY inventory + offline rows show.
            // Online methods appear only after an offline miss.
            const cat = steps.find((x) => x.step === 'catalogue');
            if (!cat || cat.status === 'notfound' || cat.status === 'skipped') return true;
            return key === 'local' || key === 'catalogue';
          }).map((key) => {
            const s = steps.find((x) => x.step === key) || { step: key, status: 'pending' as const };
            return (
              <View key={key} style={{ flexDirection: 'row', gap: 10, paddingVertical: 5, alignItems: 'flex-start' }}>
                <StepIcon status={s.status} />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>{STEP_LABELS[key]}</Text>
                  {s.detail ? <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{s.detail}</Text> : null}
                </View>
              </View>
            );
          })}
          {running ? (
            <NBButton title="Cancel · skip to manual" variant="white" onPress={cancelRun} style={{ marginTop: 8, paddingVertical: 9, minHeight: 44 }} />
          ) : null}
        </NBCard>

        {/* Local hit — or, when several parts share the code (A12), a picker */}
        {localItem && localSiblings ? (
          <NBCard style={{ backgroundColor: COLORS.lime, alignItems: 'flex-start', gap: 8 }}>
            <Sticker text="MULTIPLE PARTS — PICK ONE" variant="black" />
            <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>
              {localSiblings.length} parts share this code. Tap the right one:
            </Text>
            {localSiblings.map((it) => (
              <View key={it.id} style={{ alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>{it.name}</Text>
                  <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>{it.sku} · {it.qty} in stock</Text>
                </View>
                <NBButton title="Open" variant="black" onPress={() => { cancelledRef.current = true; store.navigate('ItemDetail', { itemId: it.id }); }} />
              </View>
            ))}
          </NBCard>
        ) : localItem ? (
          <NBCard style={{ backgroundColor: COLORS.lime, alignItems: 'flex-start', gap: 6 }}>
            <Sticker text="FOUND IN YOUR INVENTORY" variant="black" />
            <Text style={{ fontFamily: F.black, fontSize: 17, color: COLORS.black }}>{localItem.name}</Text>
            <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>
              {localItem.sku} · {localItem.qty} in stock — opening the part…
            </Text>
            <NBButton title="Open part now →" variant="black" onPress={() => { cancelledRef.current = true; store.navigate('ItemDetail', { itemId: localItem.id }); }} style={{ marginTop: 4 }} />
          </NBCard>
        ) : null}

        {/* Cache banner */}
        {!running && fromCacheAt ? (
          <NBCard style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <Sticker text={`CACHED · ${dateFmt(fromCacheAt)}`} variant="purple" />
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, marginTop: 6 }}>
                Shown instantly from the saved lookup. Refresh to re-check live sources.
              </Text>
            </View>
            <NBButton title="↻ Refresh" variant="white" onPress={() => void run(true)} style={{ paddingVertical: 9, minHeight: 44 }} />
          </NBCard>
        ) : null}

        {/* Offline queue banner */}
        {!running && wentOffline && !localItem ? (
          <NBCard>
            <Sticker text="OFFLINE — QUEUED" variant="black" />
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, marginTop: 6 }}>
              Network steps need internet. This lookup is saved in the offline queue and
              retries automatically when connection returns (or tap Retry). Payload parse,
              label OCR and manual entry work fully offline.
            </Text>
            <NBButton title="↻ Retry now" variant="lime" onPress={() => void retryQueued()} style={{ marginTop: 8 }} />
          </NBCard>
        ) : null}

        {/* Candidates */}
        {ranOnce && !running && !candidates.length && !localItem ? (
          <NBCard>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 14, color: COLORS.black }}>No source returned a usable candidate for {searchCode}.</Text>
            {tokens.length > 1 ? (
              <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, marginTop: 4 }}>
                Each code is searched separately: {tokens.map((t) => `${t.token} (${tokenKindLabel(kindOf(t.token))})`).join(' · ')}.
                Tap “Search this code” on any other token above to try it too.
              </Text>
            ) : null}
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, marginTop: 4 }}>
              That happens for unlisted codes. Try a label photo below, search the exact code in your browser, or type the details — everything you already gathered (code, GTIN, batch/expiry/serial) carries into the form.
            </Text>
          </NBCard>
        ) : null}

        {candidates.map((c) => (
          <CandidateCard key={c.id} candidate={c} onApply={() => void applyCandidate(c)} onEdit={() => editCandidate(c)} />
        ))}

        {/* Review & add */}
        {review ? (
          <NBCard style={{ gap: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>REVIEW & ADD</Text>
              <Sticker text={review.sourceLabel.split('·')[0].trim().toUpperCase()} variant="purple" />
            </View>
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
              Source: {review.sourceLabel}. Edit anything — nothing is saved until you tap below.
            </Text>
            {(review.localImageUri || review.imageUrl) ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Image
                  source={{ uri: review.localImageUri || review.imageUrl }}
                  style={{ width: 72, height: 72, borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 12, backgroundColor: COLORS.bg }}
                  resizeMode="cover"
                />
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, flex: 1 }}>
                  Photo from the source — it downloads into the part when you save (skipped silently if the download fails).
                </Text>
              </View>
            ) : null}
            <NBInput label="Part name *" value={review.name} onChangeText={(v) => setReview({ ...review, name: v })} placeholder="e.g. Brake Pad Set – Front" />
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}><NBInput label="Brand" value={review.brand} onChangeText={(v) => setReview({ ...review, brand: v })} placeholder="As stated by source" /></View>
              <View style={{ flex: 1 }}><NBInput label="Category" value={review.category} onChangeText={(v) => setReview({ ...review, category: v })} placeholder="e.g. Brake" /></View>
            </View>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}><NBInput label="SKU" value={review.sku} onChangeText={(v) => setReview({ ...review, sku: v })} autoCapitalize="characters" /></View>
              <View style={{ flex: 1 }}><NBInput label="OEM / part no." value={review.oem} onChangeText={(v) => setReview({ ...review, oem: v })} autoCapitalize="characters" /></View>
            </View>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}><NBInput label="Barcode / GTIN" value={review.barcode} onChangeText={(v) => setReview({ ...review, barcode: v })} autoCapitalize="characters" /></View>
              <View style={{ flex: 1 }}><NBInput label="Selling price ₹ (listed, editable)" value={review.price} onChangeText={(v) => setReview({ ...review, price: v })} keyboardType="decimal-pad" placeholder="0" /></View>
            </View>
            <NBInput label="Fitment (cars)" value={review.fitment} onChangeText={(v) => setReview({ ...review, fitment: v })} placeholder="Only if the source stated it" />
            <NBInput label="Notes (batch / expiry / serial / source)" value={review.notes} onChangeText={(v) => setReview({ ...review, notes: v })} multiline />
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <NBInput label="Stock IN qty" value={qtyStr} onChangeText={setQtyStr} keyboardType="number-pad" placeholder="1" />
              </View>
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, flex: 1, paddingBottom: 12 }}>
                Saving records a stock-IN movement through the same ledger as scanning — low-stock and movements stay consistent.
              </Text>
            </View>
            <NBButton
              title={`＋ ADD TO INVENTORY · STOCK IN ×${Math.max(0, parseQty(qtyStr)) || 0}`}
              loading={saving}
              onPress={() => void saveFromReview()}
              style={{ minHeight: 56 }}
            />
            <Pressable onPress={() => setReview(null)} accessibilityRole="button" accessibilityLabel="Discard this candidate" style={{ alignSelf: 'center', paddingHorizontal: 12, minHeight: 44, justifyContent: 'center' }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.red }}>Discard this candidate ✕</Text>
            </Pressable>
          </NBCard>
        ) : null}

        {/* Label photo OCR */}
        <NBCard style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>LABEL PHOTO</Text>
            <Sticker text="SCAN LABEL" variant="black" />
          </View>
          <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
            Photograph the part label/box. OCR text is read with OCR.space (internet + key in Settings), candidate fields are extracted transparently below —
            <Text style={{ fontFamily: F.bodyBold, color: COLORS.black }}> never auto-saved</Text>. Without internet, type the label out in Manual — it works fully offline.
          </Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <NBButton title="📷 Scan label" variant="black" loading={ocrBusy} onPress={() => void runOcr('camera')} style={{ flex: 1 }} textStyle={{ color: COLORS.lime }} />
            <NBButton title="🖼 Pick photo" variant="white" loading={ocrBusy} onPress={() => void runOcr('gallery')} style={{ flex: 1 }} />
          </View>
          {ocrError ? (
            <View style={{ backgroundColor: COLORS.white, borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 12, padding: 10 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.red }}>{ocrError}</Text>
            </View>
          ) : null}
          {ocrRaw ? (
            <View style={{ backgroundColor: COLORS.black, borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 12, padding: 10 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.lime }}>RAW OCR TEXT (unedited)</Text>
              <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.white, marginTop: 4 }}>{ocrRaw.slice(0, 1200)}</Text>
            </View>
          ) : null}
        </NBCard>

        {/* Browser link-outs */}
        {ranOnce && !running && searchCode ? (
          <NBCard style={{ gap: 8 }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>SEARCH THIS EXACT CODE IN YOUR BROWSER</Text>
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
              Opens "{searchCode}" + OEM spare-part terms. Hashmi never scrapes these engines — results stay in your browser; copy anything real back via Manual.
            </Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {searchLinks(searchCode).map((l) => (
                <NBButton key={l.label} title={l.label} variant="white" onPress={() => void Linking.openURL(l.url)} style={{ flex: 1, paddingVertical: 9, minHeight: 44 }} />
              ))}
            </View>
          </NBCard>
        ) : null}

        {/* Manual always available */}
        <NBButton title="✎ Enter manually instead" variant="lime" onPress={manualEntry} style={{ minHeight: 54 }} />
        <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, textAlign: 'center' }}>
          Prefilled with everything genuinely found so far. After you save, this code is remembered —
          scanning it again opens the part straight from your inventory.
        </Text>
      </View>
    </ScrollView>
  );
}

function StepIcon({ status }: { status: LookupStepResult['status'] }) {
  if (status === 'running') {
    return (
      <View style={{ width: 28, height: 28, borderRadius: 9, borderWidth: 1, borderColor: COLORS.borderSoft, backgroundColor: COLORS.white, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator size="small" color={COLORS.purple} />
      </View>
    );
  }
  const map: Record<string, { bg: string; txt: string; fg: string }> = {
    found: { bg: COLORS.lime, txt: '✓', fg: COLORS.black },
    notfound: { bg: COLORS.white, txt: '✗', fg: COLORS.muted },
    error: { bg: COLORS.red, txt: '!', fg: COLORS.white },
    offline: { bg: COLORS.black, txt: '!', fg: COLORS.lime },
    skipped: { bg: COLORS.white, txt: '↷', fg: COLORS.muted },
    pending: { bg: COLORS.white, txt: '…', fg: COLORS.muted },
  };
  const m = map[status] || map.pending;
  return (
    <View style={{ width: 28, height: 28, borderRadius: 9, borderWidth: 1, borderColor: COLORS.borderSoft, backgroundColor: m.bg, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ fontFamily: F.black, fontSize: 13, color: m.fg }}>{m.txt}</Text>
    </View>
  );
}

function CandidateCard({ candidate, onApply, onEdit }: { candidate: LookupCandidate; onApply: () => void; onEdit: () => void }) {
  const title = candidate.name || (candidate.gtin ? `Code only — GTIN ${candidate.gtin}` : candidate.batch ? `Code only — Batch ${candidate.batch}` : 'Identifiers only — no name given');
  const confVariant = candidate.confidence === 'High' ? 'lime' : candidate.confidence === 'Medium' ? 'purple' : 'black';
  const rows: Array<[string, string]> = [
    ...(candidate.brand ? [['Brand', candidate.brand] as [string, string]] : []),
    ...(candidate.category ? [['Category', candidate.category] as [string, string]] : []),
    ...(candidate.fitment ? [['Fitment', candidate.fitment] as [string, string]] : []),
    ...(candidate.oem ? [['OEM / model', candidate.oem] as [string, string]] : []),
    ...(candidate.gtin ? [['GTIN', candidate.gtin] as [string, string]] : []),
    ...(candidate.batch ? [['Batch/Lot', candidate.batch] as [string, string]] : []),
    ...(candidate.expiry ? [['Expiry', candidate.expiry] as [string, string]] : []),
    ...(candidate.serial ? [['Serial', candidate.serial] as [string, string]] : []),
    ...(candidate.price ? [['Listed price', inr(candidate.price)] as [string, string]] : []),
  ];
  return (
    <NBCard style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
        {candidate.imageUrl ? (
          <Image
            source={{ uri: candidate.imageUrl }}
            style={{ width: 64, height: 64, borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 12, backgroundColor: COLORS.bg }}
            resizeMode="cover"
          />
        ) : (
          <CategoryBadge category={candidate.category || 'PART'} size={64} />
        )}
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <Sticker text={candidate.source.toUpperCase()} variant="purple" />
            {candidate.sourceDetail ? <Sticker text={candidate.sourceDetail.toUpperCase()} variant="black" /> : null}
            <Sticker text={`${candidate.confidence.toUpperCase()} CONFIDENCE`} variant={confVariant} />
          </View>
          <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black, marginTop: 6 }} numberOfLines={3}>{title}</Text>
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, marginTop: 2 }}>{candidate.confidenceReason}</Text>
        </View>
      </View>
      {rows.length ? (
        <View style={{ borderTopWidth: 1, borderTopColor: COLORS.borderSoft, paddingTop: 6, gap: 1 }}>
          {rows.map(([k, v]) => (
            <View key={k} style={{ flexDirection: 'row', gap: 8 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, width: 96 }}>{k}</Text>
              <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black, flex: 1 }} numberOfLines={2}>{v}</Text>
            </View>
          ))}
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <NBButton title="Apply → review" onPress={onApply} style={{ flex: 1, paddingVertical: 9, minHeight: 44 }} />
        <NBButton title="Edit in form" variant="white" onPress={onEdit} style={{ flex: 1, paddingVertical: 9, minHeight: 44 }} />
      </View>
    </NBCard>
  );
}
