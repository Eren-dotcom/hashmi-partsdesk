// (6) Add / Edit part — photo, SKU scan, internet auto-fill, chips, location.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Image, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, F, ModalSheet, NBButton, NBInput, ScreenHeader, Sticker } from '../components';
import { COLORS, GST_RATES, POPULAR_CARS } from '../constants';
import { useStore } from '../store';
import {
  addCustomBrand,
  addCustomCategory,
  addItem,
  getItem,
  listBrandOptions,
  listCategories,
  listLocations,
  listSuppliers,
  updateItem,
} from '../db';
import { parseMoney, parseQty, inr, splitCodeTokens } from '../format';
import { fetchImageToFile, parseScannedCode, persistPhoto, pickPhoto, searchInternet, type InternetSuggestion } from '../services';
import { recordCodeMapping, type LookupDraft } from '../lookup';
import { generateSku } from '../semantic';
import { findItemsByCodeAll, getItemByCode, getLocationSuggestion, upsertCatalogEntry } from '../db';
import type { Item, LocationNode, Supplier } from '../types';

interface FormState {
  name: string; sku: string; barcode: string; oem: string; brand: string; category: string;
  subCategory: string; unit: string; mrp: string; supplierId: string;
  make: string; model: string; year: string; variantEngine: string;
  purchase: string; selling: string; gstRate: number; hsn: string; warranty: string;
  warehouse: string; rack: string; shelf: string; bin: string;
  minLevel: string; notes: string; photoUri: string;
}

const UNITS = ['pcs', 'set', 'pair', 'litre', 'kg', 'box', 'roll'];

const EMPTY: FormState = {
  name: '', sku: '', barcode: '', oem: '', brand: '', category: '',
  subCategory: '', unit: 'pcs', mrp: '', supplierId: '',
  make: '', model: '', year: '', variantEngine: '',
  purchase: '', selling: '',
  gstRate: 18, hsn: '', warranty: '', warehouse: '', rack: '', shelf: '', bin: '',
  minLevel: '5', notes: '', photoUri: '',
};

export function AddPartScreen({ params }: { params: Record<string, any> }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const isEdit = params.mode === 'edit' && !!params.itemId;
  const isOwner = store.isOwner;
  const [f, setF] = useState<FormState>(EMPTY);
  const [fitments, setFitments] = useState<string[]>([]);
  const [fitmentInput, setFitmentInput] = useState('');
  const [openingQty, setOpeningQty] = useState('0');
  const [locationSuggestion, setLocationSuggestion] = useState('');
  const [currentQty, setCurrentQty] = useState<number | null>(null);
  const [cats, setCats] = useState<string[]>([]);
  const [brands, setBrands] = useState<string[]>([]);
  const [customCat, setCustomCat] = useState('');
  const [customBrand, setCustomBrand] = useState('');
  const [locations, setLocations] = useState<LocationNode[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [busy, setBusy] = useState(false);
  const [webOpen, setWebOpen] = useState(false);
  const [webLoading, setWebLoading] = useState(false);
  const [webError, setWebError] = useState('');
  const [webResults, setWebResults] = useState<InternetSuggestion[]>([]);
  const appliedPrefill = useRef(false);

  const set = (patch: Partial<FormState>) => setF((prev) => ({ ...prev, ...patch }));

  useEffect(() => {
    (async () => {
      const [c, b, locs, sups] = await Promise.all([listCategories(), listBrandOptions(), listLocations(), listSuppliers()]);
      setCats(c); setBrands(b); setLocations(locs); setSuppliers(sups);
      if (isEdit) {
        const item = await getItem(params.itemId);
        if (item) {
          setF({
            name: item.name, sku: item.sku, barcode: item.barcode || '', oem: item.oem, brand: item.brand, category: item.category,
            subCategory: item.subCategory || '', unit: item.unit || 'pcs',
            mrp: item.mrp ? String(item.mrp) : '', supplierId: item.supplierId || '',
            make: item.make || '', model: item.model || '', year: item.year || '', variantEngine: item.variantEngine || '',
            purchase: String(item.purchasePrice || ''), selling: String(item.sellingPrice || ''),
            gstRate: item.gstRate, hsn: item.hsn, warranty: item.warrantyMonths ? String(item.warrantyMonths) : '',
            warehouse: item.warehouse, rack: item.rack, shelf: item.shelf, bin: item.bin,
            minLevel: String(item.minStockLevel), notes: item.notes, photoUri: item.photoUri,
          });
          setFitments(item.carFitment.split(',').map((s) => s.trim()).filter(Boolean));
          setCurrentQty(item.qty);
        }
      } else if (!isEdit) {
        setF((prev) => ({ ...prev, warehouse: prev.warehouse || 'Main Shop' }));
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEdit, params.itemId]);

  // Auto-details from a scanned QR/code: fill ONLY what the code actually carries.
  useEffect(() => {
    if (appliedPrefill.current) return;
    const draft = params.lookupDraft as LookupDraft | undefined;
    if (draft) {
      appliedPrefill.current = true;
      setF((prev) => ({
        ...prev,
        name: draft.name || prev.name,
        brand: draft.brand || prev.brand,
        category: draft.category || prev.category,
        subCategory: draft.subCategory || prev.subCategory,
        oem: draft.oem || prev.oem,
        sku: draft.sku || prev.sku,
        barcode: draft.barcode || prev.barcode,
        selling: draft.price ? String(draft.price) : prev.selling,
        mrp: draft.mrp ? String(draft.mrp) : prev.mrp,
        hsn: draft.hsn || prev.hsn,
        unit: draft.unit || prev.unit,
        make: draft.make || prev.make,
        model: draft.model || prev.model,
        year: draft.year || prev.year,
        warehouse: draft.warehouse || prev.warehouse,
        rack: draft.rack || prev.rack,
        shelf: draft.shelf || prev.shelf,
        bin: draft.bin || prev.bin,
        notes: draft.notes || prev.notes,
      }));
      if (draft.qty !== undefined && draft.qty > 0) setOpeningQty(String(draft.qty));
      // Location suggestion (editable): from the draft when present, else
      // asked from inventory (same part stocked / last used spot).
      if (draft.locationReason) setLocationSuggestion(draft.locationReason);
      if (!draft.warehouse && !draft.rack && !draft.shelf && !draft.bin) {
        getLocationSuggestion([draft.oem || '', draft.sku || '', draft.barcode || ''], draft.name || '')
          .then((sugg) => {
            if (!sugg.reason) return;
            setLocationSuggestion(sugg.reason);
            setF((prev) => ({
              ...prev,
              warehouse: sugg.warehouse || prev.warehouse,
              rack: sugg.rack || prev.rack,
              shelf: sugg.shelf || prev.shelf,
              bin: sugg.bin || prev.bin,
            }));
          })
          .catch(() => undefined);
      }
      if (draft.fitment) {
        setFitments(draft.fitment.split(',').map((s) => s.trim()).filter(Boolean));
      }
      if (draft.imageUrl) {
        fetchImageToFile(draft.imageUrl).then((uri) => { if (uri) setF((prev) => ({ ...prev, photoUri: uri })); }).catch(() => undefined);
      }
      store.toast('Fetched details filled in — review & save');
      return;
    }
    const codeRaw: string = params.prefillCode || params.suggestion?.sku || '';
    const sug = params.suggestion as InternetSuggestion | undefined;
    if (codeRaw) {
      appliedPrefill.current = true;
      const parsed = parseScannedCode(codeRaw);
      setF((prev) => ({
        ...prev,
        sku: parsed.sku || prev.sku,
        name: parsed.name || prev.name,
        oem: parsed.oem || prev.oem,
        brand: parsed.brand || prev.brand,
        selling: parsed.price > 0 ? String(parsed.price) : prev.selling,
      }));
      if (parsed.name || parsed.price > 0) {
        store.toast('QR details applied — check & save');
      }
    } else if (sug) {
      appliedPrefill.current = true;
      setF((prev) => ({
        ...prev,
        name: sug.title || prev.name,
        brand: sug.brand || prev.brand,
        sku: sug.sku || prev.sku,
        selling: sug.price > 0 ? String(sug.price) : prev.selling,
      }));
    }
  }, [params.prefillCode, params.suggestion, params.lookupDraft, store]);

  const pickPhotoFlow = useCallback(async (source: 'camera' | 'gallery') => {
    try {
      const uri = await pickPhoto(source);
      if (!uri) return;
      const saved = await persistPhoto(uri, 'part');
      setF((prev) => ({ ...prev, photoUri: saved }));
    } catch (e:any) {
      store.toast(e?.message || 'Photo failed');
    }
  }, [store]);

  const onPhotoTap = useCallback(() => {
    Alert.alert('Part photo', 'Add a photo of this part', [
      { text: '📷 Take photo', onPress: () => void pickPhotoFlow('camera') },
      { text: '🖼 Gallery', onPress: () => void pickPhotoFlow('gallery') },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }, [pickPhotoFlow]);

  const scanSku = useCallback(() => {
    store.openScanner({
      title: 'Scan SKU / barcode',
      mode: 'single',
      defaultDirection: 'IN',
      onCode: async (code) => {
        const parsed = parseScannedCode(code);
        // QR/URL payloads carry their own fields — fill the form directly.
        if (parsed.kind === 'json' || parsed.kind === 'url') {
          setF((prev) => ({
            ...prev,
            sku: parsed.sku || prev.sku,
            oem: parsed.oem || prev.oem,
            name: parsed.name || prev.name,
            brand: parsed.brand || prev.brand,
            selling: parsed.price > 0 ? String(parsed.price) : prev.selling,
          }));
          store.toast(parsed.name ? 'QR details filled in — review & save' : 'Code filled — add name & price');
          return;
        }
        // Plain/multi-token codes: known locally → fill split fields; unknown
        // → ALWAYS the fetching sheet (tokens split there), never a combined
        // dump into the SKU box.
        const toks = splitCodeTokens(code);
        const known = await getItemByCode(toks[0]?.token || code).catch(() => null);
        if (!known) {
          store.closeScanner();
          store.navigate('CodeLookup', { code });
          store.toast('Fetching real details for that code…');
          return;
        }
        setF((prev) => ({
          ...prev,
          sku: parsed.sku || prev.sku,
          barcode: toks.find((t) => t.kind === 'barcode')?.token || prev.barcode,
          oem: parsed.oem || prev.oem,
        }));
        store.toast(`${known.name} found — name/price kept, review & save`);
      },
    });
  }, [store]);

  const runWebSearch = useCallback(async () => {
    const q = (f.sku || f.oem || f.name).trim();
    if (!q) { store.toast('Enter SKU or name first'); return; }
    setWebOpen(true);
    setWebLoading(true);
    setWebError('');
    setWebResults([]);
    try {
      const res = await searchInternet(q);
      setWebResults(res.results);
      setWebError(res.error || '');
    } catch (e:any) {
      setWebError(e?.message || 'Internet search failed');
    } finally {
      setWebLoading(false);
    }
  }, [f.sku, f.oem, f.name, store]);

  const applySuggestion = useCallback((s: InternetSuggestion) => {
    setF((prev) => ({
      ...prev,
      name: s.title || prev.name,
      brand: s.brand || prev.brand,
      selling: s.price > 0 ? String(s.price) : prev.selling,
    }));
    setWebOpen(false);
    store.toast(`Applied from ${s.source}`);
  }, [store]);

  const addFitment = useCallback((car: string) => {
    const c = car.trim();
    if (c && !fitments.includes(c)) setFitments((prev) => [...prev, c]);
  }, [fitments]);

  const applyLocationNode = useCallback((node: LocationNode) => {
    const parts = node.path.split(' › ').map((s) => s.trim());
    setF((prev) => {
      const next = { ...prev };
      if (node.type === 'Warehouse') next.warehouse = parts[0] || node.name;
      else if (node.type === 'Rack') { next.warehouse = parts[0] || next.warehouse; next.rack = parts[1] || node.name; }
      else if (node.type === 'Shelf') { next.warehouse = parts[0] || next.warehouse; next.rack = parts[1] || next.rack; next.shelf = parts[2] || node.name; }
      else if (node.type === 'Bin') { next.warehouse = parts[0] || next.warehouse; next.rack = parts[1] || next.rack; next.shelf = parts[2] || next.shelf; next.bin = parts[3] || node.name; }
      else { next.warehouse = parts[0] || next.warehouse; }
      return next;
    });
  }, []);

  const save = useCallback(async () => {
    if (!f.name.trim()) { Alert.alert('Part name needed', 'Enter the part name.'); return; }
    if (!f.sku.trim()) { Alert.alert('SKU needed', 'Enter or scan the SKU / barcode.'); return; }
    const purchase = isOwner ? parseMoney(f.purchase) : 0;
    const selling = parseMoney(f.selling);
    if (selling < 0 || purchase < 0) { Alert.alert('Prices cannot be negative'); return; }
    // A12: duplicate SKUs stay allowed (no DB constraint — a shop may truly
    // stock twins), but warn first so the ambiguity is a conscious choice.
    // Scans of a duplicated code will offer all matches for picking.
    const twins = await findItemsByCodeAll(f.sku.trim(), isEdit ? params.itemId : undefined).catch(() => []);
    if (twins.length) {
      const proceed = await new Promise<boolean>((resolve) => {
        Alert.alert(
          'Duplicate SKU',
          `${twins.length} existing part${twins.length === 1 ? '' : 's'} already use${twins.length === 1 ? 's' : ''} this code: ${twins.slice(0, 3).map((t) => t.name).join(', ')}. Save another part with the same SKU?`,
          [
            { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
            { text: 'Save anyway', onPress: () => resolve(true) },
          ],
        );
      });
      if (!proceed) return;
    }
    setBusy(true);
    try {
      const structuredCar = [f.make, f.model, f.year, f.variantEngine].map((x) => x.trim()).filter(Boolean).join(' ');
      const carFitment = [...fitments, ...(structuredCar && !fitments.includes(structuredCar) ? [structuredCar] : [])].join(',');
      if (isEdit) {
        const patch: Partial<Item> = {
          name: f.name.trim(), sku: f.sku.trim() || generateSku({ oem: f.oem, barcode: f.barcode, name: f.name }, params.lookupCode as string | undefined), oem: f.oem.trim(), brand: f.brand, category: f.category,
          sellingPrice: selling, gstRate: f.gstRate, hsn: f.hsn.trim(),
          warrantyMonths: parseQty(f.warranty), warehouse: f.warehouse.trim(), rack: f.rack.trim(),
          shelf: f.shelf.trim(), bin: f.bin.trim(), minStockLevel: Math.max(0, parseQty(f.minLevel) || 5),
          notes: f.notes.trim(), photoUri: f.photoUri, carFitment,
          subCategory: f.subCategory.trim(), unit: f.unit || 'pcs', mrp: parseMoney(f.mrp),
          make: f.make.trim(), model: f.model.trim(), year: f.year.trim(), variantEngine: f.variantEngine.trim(),
          supplierId: f.supplierId || undefined,
        };
        if (isOwner) patch.purchasePrice = purchase;
        await updateItem(params.itemId, patch, store.user?.name || 'Owner');
        store.bump();
        store.toast('Part saved ✓');
        for (const c of [params.lookupCode as string | undefined, f.sku, f.oem]) {
          if (c && c.trim()) void recordCodeMapping(c, params.itemId).catch(() => undefined);
        }
        if (params.lookupDraft) {
          void upsertCatalogEntry({
            code: f.sku, oem: f.oem, sku: f.sku, name: f.name, brand: f.brand, category: f.category,
            fitment: carFitment, imageLocal: f.photoUri, price: selling, source: 'lookup:edit',
            sourceUrl: (params.lookupCode as string) || '', fetchedAt: Date.now(),
          }, store.user?.name || 'Owner').catch(() => undefined);
        }
        store.goBack();
      } else {
        const item = await addItem({
          name: f.name.trim(), sku: f.sku.trim() || generateSku({ oem: f.oem, barcode: f.barcode, name: f.name }, params.lookupCode as string | undefined), oem: f.oem.trim(), barcode: f.barcode.trim() || f.sku.trim() || generateSku({ oem: f.oem, name: f.name }),
          brand: f.brand, category: f.category, carFitment,
          purchasePrice: purchase, sellingPrice: selling, gstRate: f.gstRate, hsn: f.hsn.trim(),
          warrantyMonths: parseQty(f.warranty), warehouse: f.warehouse.trim(), rack: f.rack.trim(),
          shelf: f.shelf.trim(), bin: f.bin.trim(), minStockLevel: Math.max(0, parseQty(f.minLevel) || 5),
          photoUri: f.photoUri, notes: f.notes.trim(),
          subCategory: f.subCategory.trim(), unit: f.unit || 'pcs', mrp: parseMoney(f.mrp),
          make: f.make.trim(), model: f.model.trim(), year: f.year.trim(), variantEngine: f.variantEngine.trim(),
          supplierId: f.supplierId || undefined,
        }, Math.max(0, parseQty(openingQty)), store.user?.name || 'Owner');
        store.bump();
        store.toast(`Part saved ✓ ${item.name} · stock ${item.qty}`);
        for (const c of [params.lookupCode as string | undefined, f.sku, f.oem]) {
          if (c && c.trim()) void recordCodeMapping(c, item.id).catch(() => undefined);
        }
        if (params.lookupDraft) {
          void upsertCatalogEntry({
            code: f.sku, oem: f.oem, sku: f.sku, name: f.name, brand: f.brand, category: f.category,
            fitment: carFitment, imageLocal: f.photoUri, price: selling, source: 'lookup:edit',
            sourceUrl: (params.lookupCode as string) || '', fetchedAt: Date.now(),
          }, store.user?.name || 'Owner').catch(() => undefined);
        }
        store.goBack();
        store.navigate('ItemDetail', { itemId: item.id });
      }
    } catch (e:any) {
      Alert.alert('Could not save', e?.message || 'Try again');
    } finally {
      setBusy(false);
    }
  }, [f, fitments, openingQty, isEdit, isOwner, params.itemId, store]);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: 120 }}>
      <ScreenHeader
        title={isEdit ? 'Edit Part' : 'Add New Part'}
        onBack={store.goBack}
        badge={<Sticker text={isEdit ? 'EDIT' : 'NEW'} variant={isEdit ? 'purple' : 'lime'} />}
      />

      <View style={{ paddingHorizontal: 16, gap: 14 }}>
        {/* Photo */}
        <Pressable onPress={onPhotoTap} style={{
          borderWidth: 3, borderColor: COLORS.black, borderRadius: 16, borderStyle: 'dashed',
          backgroundColor: COLORS.white, minHeight: 150, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 14,
          shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
        }}>
          {f.photoUri ? (
            <Image source={{ uri: f.photoUri }} style={{ width: '100%', height: 170, borderRadius: 12 }} resizeMode="cover" />
          ) : (
            <>
              <Text style={{ fontSize: 40 }}>📷</Text>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 14, color: COLORS.black }}>Tap to add photo</Text>
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>JPG / PNG · big clear photos sell faster</Text>
            </>
          )}
          <Sticker text="AI AUTO-FILL VIA QR" variant="purple" />
        </Pressable>

        <NBInput label="Part name *" value={f.name} onChangeText={(v) => set({ name: v })} placeholder="e.g. Brake Pad Set – Front" />
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
          <View style={{ flex: 1 }}>
            <NBInput label="SKU *" value={f.sku} onChangeText={(v) => set({ sku: v })} placeholder="e.g. HM-BPS-1029" autoCapitalize="characters" />
            <NBInput label="Barcode / GTIN (scannable retail code)" value={f.barcode} onChangeText={(v) => set({ barcode: v })} placeholder="e.g. 8901234567890" autoCapitalize="characters" />
          </View>
          <NBButton title="⌗ Scan" variant="black" onPress={scanSku} style={{ minWidth: 104 }} />
        </View>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <NBButton title="🌐 Internet auto-fill" variant="white" onPress={() => void runWebSearch()} style={{ flex: 1 }} />
          <NBButton title="Paste QR text" variant="white" onPress={() => {
            const parsed = parseScannedCode(f.sku);
            if (parsed.kind !== 'sku') {
              setF((prev) => ({
                ...prev, sku: parsed.sku, name: parsed.name || prev.name, brand: parsed.brand || prev.brand,
                oem: parsed.oem || prev.oem, selling: parsed.price > 0 ? String(parsed.price) : prev.selling,
              }));
              store.toast('QR/URL details parsed ✓');
            } else {
              store.toast('Tip: paste JSON or a URL (sku=…&name=…) into SKU, or use Scan');
            }
          }} style={{ flex: 1 }} />
        </View>
        <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
          Scan a supplier QR (JSON or URL with sku/name/price) and the form fills itself. Nothing is invented — only what the code carries.
        </Text>

        <NBInput label="OEM number" value={f.oem} onChangeText={(v) => set({ oem: v })} placeholder="OEM / cross reference (searchable)" autoCapitalize="characters" />

        {/* Brand */}
        <View style={{ gap: 8 }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black, letterSpacing: 0.6 }}>BRAND</Text>
          <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {brands.map((b) => (
              <Chip key={b} label={b} selected={f.brand === b} onPress={() => set({ brand: f.brand === b ? '' : b })} />
            ))}
          </ScrollView>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <NBInput value={customBrand} onChangeText={setCustomBrand} placeholder="+ Custom brand" />
            </View>
            <NBButton title="Add" variant="purple" disabled={!customBrand.trim()} onPress={async () => {
              const next = await addCustomBrand(customBrand);
              setBrands(next);
              set({ brand: customBrand.trim() });
              setCustomBrand('');
            }} />
          </View>
        </View>

        {/* Category */}
        <View style={{ gap: 8 }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black, letterSpacing: 0.6 }}>CATEGORY</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {cats.map((c) => (
              <Chip key={c} label={c} selected={f.category === c} onPress={() => set({ category: f.category === c ? '' : c })} />
            ))}
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <NBInput value={customCat} onChangeText={setCustomCat} placeholder="+ Custom category" />
            </View>
            <NBButton title="Add" variant="purple" disabled={!customCat.trim()} onPress={async () => {
              const next = await addCustomCategory(customCat);
              setCats(next);
              set({ category: customCat.trim() });
              setCustomCat('');
            }} />
          </View>
        </View>

        {/* Sub-category / unit / supplier */}
        <View style={{ gap: 8 }}>
          <NBInput label="Sub-category" value={f.subCategory} onChangeText={(v) => set({ subCategory: v })} placeholder="e.g. Front axle pads, LED bulbs 6000K…" />
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black, letterSpacing: 0.6 }}>UNIT OF SALE</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {UNITS.map((u) => (
              <Chip key={u} label={u} selected={f.unit === u} onPress={() => set({ unit: u })} small />
            ))}
          </View>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black, letterSpacing: 0.6 }}>DEFAULT SUPPLIER</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Chip label="None" selected={!f.supplierId} onPress={() => set({ supplierId: '' })} small />
            {suppliers.map((sp) => (
              <Chip key={sp.id} label={sp.name} selected={f.supplierId === sp.id} onPress={() => set({ supplierId: sp.id })} small />
            ))}
          </View>
          {suppliers.length === 0 ? (
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>No suppliers yet — add them in More → Suppliers, or just save the part now.</Text>
          ) : null}
        </View>

        {/* Prices */}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}>
            {isOwner ? (
              <NBInput label="Purchase price ₹" value={f.purchase} onChangeText={(v) => set({ purchase: v })} placeholder="e.g. 850" keyboardType="decimal-pad" />
            ) : (
              <View style={{ gap: 4 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>PURCHASE PRICE ₹</Text>
                <View style={{
                  borderWidth: 3, borderColor: COLORS.black, borderRadius: 12, backgroundColor: COLORS.bg,
                  padding: 12, minHeight: 50, justifyContent: 'center',
                }}>
                  <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.muted }}>🔒 Owner only</Text>
                </View>
              </View>
            )}
          </View>
          <View style={{ flex: 1 }}>
            <NBInput label="Selling price ₹ (ex-GST)" value={f.selling} onChangeText={(v) => set({ selling: v })} placeholder="e.g. 1,299" keyboardType="decimal-pad" boxStyle={{}} />
          </View>
        </View>
        {f.selling && isOwner && parseMoney(f.purchase) > 0 ? (
          <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.purple }}>
            Margin {inr(parseMoney(f.selling) - parseMoney(f.purchase))} per pc
          </Text>
        ) : null}

        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}>
            <NBInput label="HSN code" value={f.hsn} onChangeText={(v) => set({ hsn: v })} placeholder="e.g. 8708" keyboardType="number-pad" />
          </View>
          <View style={{ flex: 1 }}>
            <NBInput label="Warranty (months)" value={f.warranty} onChangeText={(v) => set({ warranty: v })} placeholder="e.g. 6" keyboardType="number-pad" />
          </View>
          <View style={{ flex: 1 }}>
            <NBInput label="Min stock level" value={f.minLevel} onChangeText={(v) => set({ minLevel: v })} placeholder="e.g. 5" keyboardType="number-pad" />
          </View>
        </View>

        <NBInput label="MRP ₹ (printed price, optional)" value={f.mrp} onChangeText={(v) => set({ mrp: v })} placeholder="e.g. 1,899" keyboardType="decimal-pad" hint="Shown on labels & part detail. Selling price stays the ex-GST bill rate." />

        {/* GST */}
        <View style={{ gap: 8 }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black, letterSpacing: 0.6 }}>GST RATE</Text>
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            {GST_RATES.map((r) => (
              <Chip key={r} label={`${r}%`} selected={f.gstRate === r} onPress={() => set({ gstRate: r })} />
            ))}
          </View>
        </View>

        {/* Opening qty / current qty */}
        {!isEdit ? (
          <NBInput
            label={`Opening stock qty (${f.unit || 'pcs'})`}
            value={openingQty}
            onChangeText={setOpeningQty}
            keyboardType="number-pad"
            hint="Written as the OPENING ledger entry. Later moves always go through Stock IN/OUT."
          />
        ) : (
          <View style={{
            borderWidth: 3, borderColor: COLORS.black, borderRadius: 12, backgroundColor: COLORS.lime, padding: 12,
          }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>
              Current stock: {currentQty ?? '—'} pcs (change it from Part Detail → Stock IN/OUT so the ledger stays honest)
            </Text>
          </View>
        )}

        {/* Location */}
        <View style={{ gap: 8 }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black, letterSpacing: 0.6 }}>STOCK LOCATION · WAREHOUSE › RACK › SHELF › BIN</Text>
          {locationSuggestion ? (
            <View style={{ borderWidth: 2, borderColor: COLORS.black, borderRadius: 10, backgroundColor: '#FFF3C4', padding: 8, paddingHorizontal: 10 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>💡 Suggested spot: {locationSuggestion} — editable below</Text>
            </View>
          ) : null}
          {locations.length ? (
            <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              {locations.slice(0, 12).map((n) => (
                <Chip key={n.id} label={n.path} small onPress={() => applyLocationNode(n)} />
              ))}
            </ScrollView>
          ) : null}
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}><NBInput label="Warehouse" value={f.warehouse} onChangeText={(v) => set({ warehouse: v })} placeholder="e.g. Main Shop" /></View>
            <View style={{ flex: 1 }}><NBInput label="Rack" value={f.rack} onChangeText={(v) => set({ rack: v })} placeholder="e.g. A-04" /></View>
          </View>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}><NBInput label="Shelf" value={f.shelf} onChangeText={(v) => set({ shelf: v })} placeholder="e.g. Shelf 2" /></View>
            <View style={{ flex: 1 }}><NBInput label="Bin" value={f.bin} onChangeText={(v) => set({ bin: v })} placeholder="e.g. Bin 1" /></View>
          </View>
        </View>

        {/* Fitment */}
        <View style={{ gap: 8 }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black, letterSpacing: 0.6 }}>VEHICLE FITMENT (CARS)</Text>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}><NBInput label="Make" value={f.make} onChangeText={(v) => set({ make: v })} placeholder="Maruti Suzuki" /></View>
            <View style={{ flex: 1 }}><NBInput label="Model" value={f.model} onChangeText={(v) => set({ model: v })} placeholder="Swift / Baleno" /></View>
          </View>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}><NBInput label="Year" value={f.year} onChangeText={(v) => set({ year: v })} placeholder="2018–2024" /></View>
            <View style={{ flex: 1 }}><NBInput label="Variant / Engine" value={f.variantEngine} onChangeText={(v) => set({ variantEngine: v })} placeholder="1.2L petrol · VDi" /></View>
          </View>
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>Structured fitment is searchable by make, model and year, and is also saved into the fitment chips automatically.</Text>
          {fitments.length ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {fitments.map((c) => (
                <Pressable key={c} onPress={() => setFitments((prev) => prev.filter((x) => x !== c))}>
                  <Chip label={`${c} ✕`} selected onPress={() => setFitments((prev) => prev.filter((x) => x !== c))} />
                </Pressable>
              ))}
            </View>
          ) : null}
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <NBInput value={fitmentInput} onChangeText={setFitmentInput} placeholder="Add car model…" onSubmitEditing={() => { addFitment(fitmentInput); setFitmentInput(''); }} />
            </View>
            <NBButton title="＋ Add" variant="purple" disabled={!fitmentInput.trim()} onPress={() => { addFitment(fitmentInput); setFitmentInput(''); }} />
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {POPULAR_CARS.filter((c) => !fitments.includes(c)).slice(0, 18).map((c) => (
              <Chip key={c} label={c} small onPress={() => addFitment(c)} />
            ))}
          </View>
        </View>

        <NBInput label="Notes" value={f.notes} onChangeText={(v) => set({ notes: v })} placeholder="Anything the team should know…" multiline />

        <NBButton title={isEdit ? 'SAVE CHANGES →' : 'SAVE PART →'} loading={busy} onPress={() => void save()} />
        <NBButton title="Cancel" variant="white" onPress={store.goBack} />
        <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, textAlign: 'center' }}>
          {isOwner ? 'Purchase price stays owner-only and is hidden from staff.' : 'Your role hides purchase price. The owner sets cost later.'}
        </Text>
      </View>

      <ModalSheet visible={webOpen} onClose={() => setWebOpen(false)} title="Internet auto-fill">
        {webLoading ? (
          <Text style={{ fontFamily: F.bodyBold, color: COLORS.muted, paddingVertical: 14 }}>
            Searching the internet for “{f.sku || f.name}”…
          </Text>
        ) : webError ? (
          <View style={{ gap: 8, paddingVertical: 6 }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 14, color: COLORS.red }}>{webError}</Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>Fill the fields manually below — they work fully offline.</Text>
          </View>
        ) : (
          <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 420 }}>
            {webResults.map((s, i) => (
              <Pressable key={i} onPress={() => applySuggestion(s)} style={{ marginBottom: 10 }}>
                <View style={{
                  borderWidth: 3, borderColor: COLORS.black, borderRadius: 14, backgroundColor: COLORS.white, padding: 12,
                  shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
                }}>
                  <Sticker text={s.source.toUpperCase()} variant="purple" />
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 15, color: COLORS.black, marginTop: 8 }}>{s.title}</Text>
                  <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
                    {s.brand ? `${s.brand} · ` : ''}{s.price > 0 ? inr(s.price) : 'price not listed'}
                  </Text>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple, marginTop: 4 }}>Tap to auto-fill →</Text>
                </View>
              </Pressable>
            ))}
          </ScrollView>
        )}
      </ModalSheet>
    </ScrollView>
  );
}
