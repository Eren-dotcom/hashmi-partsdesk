import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Pressable,
  Image,
  ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import { useNavigation, useRoute } from '@react-navigation/native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, radius, spacing } from '../lib/theme';
import { generateSKU, parseFitment } from '../lib/utils';
import { searchPartOnline, SearchResult } from '../lib/internetSearch';
import {
  Card,
  GradientButton,
  Input,
  KA,
  Chip,
  OutlineButton,
} from '../components/ui';

export default function AddItemScreen() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const { tr, categories, repo, showToast, setScanContext, refreshStats, isOwner } = useApp();
  const editId = route.params?.id as number | undefined;
  const prefill = route.params?.prefill || {};

  const [name, setName] = useState(prefill.name || '');
  const [sku, setSku] = useState(prefill.sku || '');
  const [oem, setOem] = useState(prefill.oem || '');
  const [barcode, setBarcode] = useState(prefill.barcode || '');
  const [brand, setBrand] = useState(prefill.brand || '');
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [subCategory, setSubCategory] = useState('');
  const [unit, setUnit] = useState('pcs');
  const [qty, setQty] = useState(String(prefill.qty ?? '0'));
  const [reorder, setReorder] = useState('5');
  const [purchase, setPurchase] = useState(String(prefill.purchase_price ?? '0'));
  const [mrp, setMrp] = useState('0');
  const [selling, setSelling] = useState(String(prefill.selling_price ?? '0'));
  const [gst, setGst] = useState('18');
  const [hsn, setHsn] = useState('');
  const [warranty, setWarranty] = useState('0');
  const [notes, setNotes] = useState('');
  const [photo, setPhoto] = useState('');
  const [rack, setRack] = useState('');
  const [shelf, setShelf] = useState('');
  const [bin, setBin] = useState('');
  const [warehouse, setWarehouse] = useState('Shop');
  const [fitmentMake, setFitmentMake] = useState('');
  const [fitmentModel, setFitmentModel] = useState('');
  const [fitmentYear, setFitmentYear] = useState('');
  const [fitmentVariant, setFitmentVariant] = useState('');
  const [supplierId, setSupplierId] = useState<number | null>(null);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [locations, setLocations] = useState<any[]>([]);
  const [locationSiteId, setLocationSiteId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchErr, setSearchErr] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [showSearch, setShowSearch] = useState(false);

  useEffect(() => {
    (async () => {
      const [sups, locs] = await Promise.all([repo.getSuppliers(), repo.getLocations()]);
      setSuppliers(sups);
      setLocations(locs);
      const def = locs.find((l: any) => l.is_default) || locs[0];
      if (def) setLocationSiteId(def.id);

      if (editId) {
        const it = await repo.getItem(editId);
        if (it) {
          setName(it.name);
          setSku(it.sku);
          setOem(it.oem);
          setBarcode(it.barcode);
          setBrand(it.brand);
          setCategoryId(it.category_id);
          setSubCategory(it.sub_category);
          setUnit(it.unit);
          setQty(String(it.qty));
          setReorder(String(it.reorder_point));
          setPurchase(String(it.purchase_price));
          setMrp(String(it.mrp));
          setSelling(String(it.selling_price));
          setGst(String(it.gst_percent));
          setHsn(it.hsn);
          setWarranty(String(it.warranty_months));
          setNotes(it.notes);
          setPhoto(it.photo_uri);
          setRack(it.rack);
          setShelf(it.shelf);
          setBin(it.bin);
          setWarehouse(it.warehouse || 'Shop');
          setSupplierId(it.supplier_id);
          setLocationSiteId(it.location_site_id);
          const f = parseFitment(it.fitment_json)[0];
          if (f) {
            setFitmentMake(f.make || '');
            setFitmentModel(f.model || '');
            setFitmentYear(f.year_from || '');
            setFitmentVariant(f.variant || '');
          }
        }
      }
    })();
  }, [editId]);

  // Apply scan return
  useEffect(() => {
    const p = route.params?.prefill;
    if (p) {
      if (p.name) setName(p.name);
      if (p.sku) setSku(p.sku);
      if (p.oem) setOem(p.oem);
      if (p.barcode) setBarcode(p.barcode);
      if (p.brand) setBrand(p.brand);
      if (p.selling_price) setSelling(String(p.selling_price));
    }
  }, [route.params?.prefill]);

  const pickImage = async (fromCamera: boolean) => {
    const perm = fromCamera
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      showToast('Permission required', 'error');
      return;
    }
    const res = fromCamera
      ? await ImagePicker.launchCameraAsync({ quality: 0.8 })
      : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.8 });
    if (res.canceled || !res.assets?.[0]) return;
    const manip = await ImageManipulator.manipulateAsync(
      res.assets[0].uri,
      [{ resize: { width: 900 } }],
      { compress: 0.7, format: ImageManipulator.SaveFormat.JPEG }
    );
    setPhoto(manip.uri);
  };

  const onInternetSearch = async () => {
    const q = oem || barcode || sku || name;
    if (!q.trim()) {
      showToast('Enter name, OEM or barcode first', 'error');
      return;
    }
    setSearching(true);
    setSearchErr('');
    setShowSearch(true);
    setSearchResults([]);
    const res = await searchPartOnline(q);
    setSearching(false);
    if (res.offline) setSearchErr(res.error || 'Offline');
    else if (res.error && !res.results.length) setSearchErr(res.error);
    setSearchResults(res.results);
  };

  const applySearch = (r: SearchResult) => {
    if (r.name) setName(r.name);
    if (r.brand) setBrand(r.brand);
    if (r.oem) setOem(r.oem);
    if (r.image) setPhoto(r.image);
    if (r.category) {
      const cat = categories.find((c) => c.name.toLowerCase() === r.category!.toLowerCase());
      if (cat) setCategoryId(cat.id);
    }
    if (r.fitment) setNotes((n) => (n ? n + '\n' : '') + r.fitment);
    setShowSearch(false);
    showToast('Details applied from search', 'success');
  };

  const save = async () => {
    if (!name.trim()) {
      showToast('Part name required', 'error');
      return;
    }
    setSaving(true);
    try {
      const fitment_json = JSON.stringify(
        fitmentMake
          ? [{ make: fitmentMake, model: fitmentModel, year_from: fitmentYear, variant: fitmentVariant }]
          : []
      );
      const payload = {
        name: name.trim(),
        sku: sku.trim() || generateSKU(name, brand),
        oem: oem.trim(),
        barcode: barcode.trim() || sku.trim(),
        brand: brand.trim(),
        category_id: categoryId,
        sub_category: subCategory,
        unit,
        qty: editId ? undefined : Number(qty) || 0,
        reorder_point: Number(reorder) || 0,
        purchase_price: Number(purchase) || 0,
        mrp: Number(mrp) || 0,
        selling_price: Number(selling) || 0,
        gst_percent: Number(gst) || 0,
        hsn,
        supplier_id: supplierId,
        warranty_months: Number(warranty) || 0,
        notes,
        photo_uri: photo,
        warehouse,
        rack,
        shelf,
        bin,
        location_site_id: locationSiteId,
        fitment_json,
      };

      if (editId) {
        const { qty: _q, ...rest } = payload as any;
        await repo.updateItem(editId, rest);
        showToast('Item updated', 'success');
        nav.goBack();
      } else {
        // duplicate guard
        if (payload.sku) {
          const ex = await repo.findItemByCode(payload.sku);
          if (ex) {
            showToast('SKU already exists', 'error');
            setSaving(false);
            return;
          }
        }
        if (payload.barcode) {
          const ex = await repo.findItemByCode(payload.barcode);
          if (ex) {
            showToast('Barcode already exists — opening item', 'info');
            nav.replace('ItemDetail', { id: ex.id });
            setSaving(false);
            return;
          }
        }
        const id = await repo.createItem(payload as any);
        await refreshStats();
        showToast('Saved to inventory', 'success');
        nav.replace('ItemDetail', { id });
      }
    } catch (e: any) {
      showToast(e?.message || 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['bottom']}>
      <KA>
        <View style={[styles.header, { paddingTop: Math.max(insets.top, 12) + 4 }]}>
          <Pressable onPress={() => nav.goBack()} hitSlop={10}>
            <Ionicons name="arrow-back" size={24} color={colors.text} />
          </Pressable>
          <Text style={styles.title}>{editId ? tr('editItem') : tr('addItem')}</Text>
          <Pressable
            onPress={() => {
              setScanContext({ mode: 'add', title: 'Scan to autofill' });
              nav.navigate('ScanModal');
            }}
          >
            <Ionicons name="qr-code-outline" size={22} color={colors.amber} />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
          {/* Photo */}
          <Pressable style={styles.photo} onPress={() => pickImage(false)}>
            {photo ? (
              <Image source={{ uri: photo }} style={styles.photoImg} />
            ) : (
              <>
                <Ionicons name="camera" size={28} color={colors.amber} />
                <Text style={styles.photoText}>Add item photo</Text>
                <Text style={styles.photoHint}>Camera or gallery</Text>
              </>
            )}
          </Pressable>
          <View style={{ flexDirection: 'row', gap: 10, marginBottom: 14 }}>
            <OutlineButton title="Camera" icon="camera" onPress={() => pickImage(true)} style={{ flex: 1 }} />
            <OutlineButton title="Gallery" icon="images" onPress={() => pickImage(false)} style={{ flex: 1 }} />
          </View>

          {/* Internet search card */}
          <Pressable onPress={onInternetSearch}>
            <Card style={styles.netCard}>
              <View style={styles.netIcon}>
                <Ionicons name="globe-outline" size={22} color="#60A5FA" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.netTitle}>{tr('searchOnInternet')}</Text>
                <Text style={styles.netHint}>{tr('searchOnInternetHint')}</Text>
              </View>
              {searching ? <ActivityIndicator color="#60A5FA" /> : <Ionicons name="chevron-forward" size={18} color="#60A5FA" />}
            </Card>
          </Pressable>

          {showSearch ? (
            <Card style={{ marginBottom: 14 }}>
              {searching ? (
                <Text style={{ color: colors.textSecondary }}>Searching online…</Text>
              ) : searchErr ? (
                <Text style={{ color: colors.red }}>{searchErr}</Text>
              ) : searchResults.length === 0 ? (
                <Text style={{ color: colors.textMuted }}>No results</Text>
              ) : (
                searchResults.map((r) => (
                  <Pressable key={r.id} onPress={() => applySearch(r)} style={styles.searchRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: colors.text, fontWeight: '700' }}>{r.name}</Text>
                      <Text style={{ color: colors.textMuted, fontSize: 11 }}>
                        {[r.brand, r.category, r.source].filter(Boolean).join(' · ')}
                      </Text>
                    </View>
                    <Ionicons name="add-circle" size={22} color={colors.amber} />
                  </Pressable>
                ))
              )}
            </Card>
          ) : null}

          <Input label={tr('partName')} value={name} onChangeText={setName} placeholder="e.g. Brake Disc — Front" />
          <View style={styles.row2}>
            <View style={{ flex: 1 }}>
              <Input label="SKU" value={sku} onChangeText={setSku} placeholder="Auto if empty" />
            </View>
            <View style={{ width: 10 }} />
            <View style={{ flex: 1 }}>
              <Input label="OEM" value={oem} onChangeText={setOem} placeholder="OEM number" />
            </View>
          </View>
          <Input label="Barcode value" value={barcode} onChangeText={setBarcode} placeholder="Scanned code" />
          <Input label={tr('brand')} value={brand} onChangeText={setBrand} />

          <Text style={styles.label}>{tr('category')}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
            {categories.map((c) => (
              <Chip key={c.id} label={c.name} active={categoryId === c.id} onPress={() => setCategoryId(c.id)} color={c.color} />
            ))}
          </ScrollView>
          <Input label="Sub-category" value={subCategory} onChangeText={setSubCategory} />

          <Text style={styles.label}>{tr('locationInShop')}</Text>
          <View style={styles.row2}>
            <View style={{ flex: 1 }}><Input label={tr('rack')} value={rack} onChangeText={setRack} placeholder="A" /></View>
            <View style={{ width: 8 }} />
            <View style={{ flex: 1 }}><Input label={tr('shelf')} value={shelf} onChangeText={setShelf} placeholder="2" /></View>
            <View style={{ width: 8 }} />
            <View style={{ flex: 1 }}><Input label={tr('bin')} value={bin} onChangeText={setBin} placeholder="14" /></View>
          </View>
          <Input label="Warehouse / Site" value={warehouse} onChangeText={setWarehouse} />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
            {locations.map((l) => (
              <Chip key={l.id} label={l.name} active={locationSiteId === l.id} onPress={() => setLocationSiteId(l.id)} />
            ))}
          </ScrollView>

          <Text style={styles.label}>Compatible cars (fitment)</Text>
          <View style={styles.row2}>
            <View style={{ flex: 1 }}><Input label="Make" value={fitmentMake} onChangeText={setFitmentMake} placeholder="Maruti" /></View>
            <View style={{ width: 8 }} />
            <View style={{ flex: 1 }}><Input label="Model" value={fitmentModel} onChangeText={setFitmentModel} placeholder="Swift" /></View>
          </View>
          <View style={styles.row2}>
            <View style={{ flex: 1 }}><Input label="Year" value={fitmentYear} onChangeText={setFitmentYear} placeholder="2018" keyboardType="number-pad" /></View>
            <View style={{ width: 8 }} />
            <View style={{ flex: 1 }}><Input label="Variant / Engine" value={fitmentVariant} onChangeText={setFitmentVariant} placeholder="VXI / 1.2" /></View>
          </View>

          {!editId ? <Input label={tr('quantity')} value={qty} onChangeText={setQty} keyboardType="decimal-pad" /> : null}
          <Input label="Reorder point" value={reorder} onChangeText={setReorder} keyboardType="decimal-pad" />
          <Input label="Unit" value={unit} onChangeText={setUnit} placeholder="pcs" />

          {isOwner ? (
            <Input label={tr('purchasePrice')} value={purchase} onChangeText={setPurchase} keyboardType="decimal-pad" />
          ) : null}
          <View style={styles.row2}>
            <View style={{ flex: 1 }}><Input label="MRP" value={mrp} onChangeText={setMrp} keyboardType="decimal-pad" /></View>
            <View style={{ width: 8 }} />
            <View style={{ flex: 1 }}><Input label={tr('sellingPrice')} value={selling} onChangeText={setSelling} keyboardType="decimal-pad" /></View>
          </View>
          <View style={styles.row2}>
            <View style={{ flex: 1 }}><Input label="GST %" value={gst} onChangeText={setGst} keyboardType="decimal-pad" /></View>
            <View style={{ width: 8 }} />
            <View style={{ flex: 1 }}><Input label="HSN" value={hsn} onChangeText={setHsn} /></View>
          </View>
          <Input label="Warranty (months)" value={warranty} onChangeText={setWarranty} keyboardType="number-pad" />

          <Text style={styles.label}>{tr('supplier')}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
            <Chip label="None" active={!supplierId} onPress={() => setSupplierId(null)} />
            {suppliers.map((s) => (
              <Chip key={s.id} label={s.name} active={supplierId === s.id} onPress={() => setSupplierId(s.id)} />
            ))}
          </ScrollView>

          <Input label={tr('notes')} value={notes} onChangeText={setNotes} multiline style={{ minHeight: 80, textAlignVertical: 'top' }} />

          <GradientButton
            title={saving ? tr('loading') : tr('saveToInventory')}
            onPress={save}
            disabled={saving}
            icon="checkmark"
          />
        </ScrollView>
      </KA>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingTop: 14, paddingBottom: 10,
  },
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
  photo: {
    height: 140,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    borderStyle: 'dashed',
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
    overflow: 'hidden',
  },
  photoImg: { width: '100%', height: '100%' },
  photoText: { color: colors.text, fontWeight: '700', marginTop: 8 },
  photoHint: { color: colors.textMuted, fontSize: 12 },
  netCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: colors.blueCard,
    borderColor: colors.blueCardBorder,
    marginBottom: 14,
  },
  netIcon: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: 'rgba(96,165,250,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  netTitle: { color: '#93C5FD', fontWeight: '800' },
  netHint: { color: '#7DD3FC', fontSize: 11, marginTop: 2 },
  label: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
    marginBottom: 8,
    textTransform: 'uppercase',
  },
  row2: { flexDirection: 'row' },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: 14, paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.cardBorder,
    gap: 8,
  },
});
