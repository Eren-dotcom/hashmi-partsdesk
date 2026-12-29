// Vehicle garage — save customer vehicles (make/model/year/fuel) on this
// phone; one tap applies the shared Year/Model/Vehicle-brand catalogue
// filters and opens fitting parts, with a live count of fitting stock.

import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, F, NBButton, NBCard, NBInput, ScreenHeader, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { getSetting, listItems, setSetting } from '../db';
import {
  garageCatalogueFilters, garageFitsInventoryItem, normalizeGarageVehicle,
  validateGarageVehicle, type GarageVehicle,
} from '../features';
import type { Item } from '../types';

const STORAGE_KEY = 'garage_vehicles_v1';
const FUELS = ['Petrol', 'Diesel', 'CNG', 'Electric', 'Hybrid'];

function parseStored(raw: string): GarageVehicle[] {
  try {
    const arr = JSON.parse(raw || '[]');
    if (!Array.isArray(arr)) return [];
    return arr
      .map((v: any) => normalizeGarageVehicle(v || {}, String(v?.id || `g-${Math.random().toString(36).slice(2, 9)}`)))
      .filter((v) => v.make && v.model && !validateGarageVehicle(v).length);
  } catch {
    return [];
  }
}

export function GarageScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [vehicles, setVehicles] = useState<GarageVehicle[]>([]);
  const [stockCounts, setStockCounts] = useState<Record<string, number>>({});
  const [loaded, setLoaded] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [year, setYear] = useState('');
  const [fuel, setFuel] = useState('Petrol');
  const [errors, setErrors] = useState<string[]>([]);

  const load = useCallback(async () => {
    const raw = await getSetting(STORAGE_KEY, '[]').catch(() => '[]');
    const list = parseStored(raw);
    setVehicles(list);
    const items = await listItems({}).catch(() => [] as Item[]);
    const counts: Record<string, number> = {};
    for (const v of list) counts[v.id] = items.filter((i) => garageFitsInventoryItem(v, i)).length;
    setStockCounts(counts);
    setLoaded(true);
  }, []);

  useEffect(() => { void load(); }, [load, store.version]);

  const persist = useCallback(async (next: GarageVehicle[]) => {
    setVehicles(next);
    await setSetting(STORAGE_KEY, JSON.stringify(next)).catch(() => undefined);
  }, []);

  const resetForm = () => {
    setEditingId('');
    setCustomerName('');
    setMake('');
    setModel('');
    setYear('');
    setFuel('Petrol');
    setErrors([]);
  };

  const save = useCallback(async () => {
    const errs = validateGarageVehicle({ make, model, year: year.trim() || undefined, fuel });
    setErrors(errs);
    if (errs.length) return;
    const id = editingId || `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const v = normalizeGarageVehicle({ make, model, year: year.trim() || undefined, fuel, customerName }, id);
    const next = editingId ? vehicles.map((x) => (x.id === id ? v : x)) : [...vehicles, v];
    await persist(next);
    resetForm();
    store.toast(editingId ? 'Vehicle updated ✓' : 'Vehicle saved to garage ✓');
    void load();
  }, [make, model, year, fuel, customerName, editingId, vehicles, persist, store, load]);

  const remove = useCallback(async (id: string) => {
    await persist(vehicles.filter((v) => v.id !== id));
    if (editingId === id) resetForm();
    store.toast('Vehicle removed from garage');
  }, [vehicles, persist, editingId, store]);

  const startEdit = (v: GarageVehicle) => {
    setEditingId(v.id);
    setCustomerName(v.customerName || '');
    setMake(v.make);
    setModel(v.model);
    setYear(v.year ? String(v.year) : '');
    setFuel(v.fuel || 'Petrol');
    setErrors([]);
  };

  const fittingParts = (v: GarageVehicle) => {
    store.setCatalogueFilters(garageCatalogueFilters(v));
    store.navigate('Catalogue', { query: v.model });
    store.toast(`Showing parts that fit ${v.make} ${v.model}${v.year ? ` ${v.year}` : ''}`);
  };

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }}
      contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 86 }}>
      <ScreenHeader title="Vehicle Garage" subtitle="Customer vehicles · one tap to fitting parts" onBack={store.goBack} badge={<Sticker text={`${vehicles.length}`} variant="lime" />} />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        {loaded && vehicles.length === 0 ? (
          <NBCard style={{ gap: 8, alignItems: 'center' }}>
            <Text style={{ fontSize: 34 }}>🚗</Text>
            <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black, textAlign: 'center' }}>No vehicles saved yet</Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, textAlign: 'center' }}>
              Add a customer&apos;s car below. Then one tap shows every catalogue part and stock item that fits it — no retyping the model every time.
            </Text>
          </NBCard>
        ) : null}

        {vehicles.map((v) => (
          <NBCard key={v.id} style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ fontFamily: F.black, fontSize: 17, color: COLORS.black }} numberOfLines={2}>
                  {[v.make, v.model].filter(Boolean).join(' ')}
                  {v.year ? ` · ${v.year}` : ''}
                </Text>
                <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }} numberOfLines={1}>
                  {[v.customerName, v.fuel].filter(Boolean).join(' · ') || 'Vehicle'}
                </Text>
              </View>
              <Sticker text={`${stockCounts[v.id] ?? 0} IN STOCK`} variant={stockCounts[v.id] ? 'lime' : 'white'} />
            </View>
            <NBButton title="Fitting parts →" variant="lime" onPress={() => fittingParts(v)} style={{ minHeight: 48 }} />
            <View style={{ flexDirection: 'row', gap: 14 }}>
              <Pressable onPress={() => startEdit(v)} style={{ paddingVertical: 4 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>✎ Edit</Text>
              </Pressable>
              <Pressable onPress={() => void remove(v.id)} style={{ paddingVertical: 4 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.red }}>🗑 Remove</Text>
              </Pressable>
            </View>
          </NBCard>
        ))}

        <NBCard style={{ gap: 10 }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>
            {editingId ? 'EDIT VEHICLE' : 'ADD A VEHICLE'}
          </Text>
          <NBInput label="Customer name (optional)" value={customerName} onChangeText={setCustomerName} placeholder="Who owns this car?" />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <NBInput label="Vehicle brand *" value={make} onChangeText={setMake} placeholder="Maruti Suzuki" />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <NBInput label="Model *" value={model} onChangeText={setModel} placeholder="Swift" />
            </View>
          </View>
          <NBInput label="Year (optional)" value={year} onChangeText={setYear} keyboardType="number-pad" placeholder="2018" hint="One year, or leave blank — the Year filter uses it exactly." />
          <View>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black, letterSpacing: 0.6, marginBottom: 5 }}>FUEL</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {FUELS.map((f) => (
                <Chip key={f} label={f} small selected={fuel === f} onPress={() => setFuel(f)} />
              ))}
            </View>
          </View>
          {errors.length ? (
            <View style={{ gap: 2 }}>
              {errors.map((e) => <Text key={e} style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.red }}>{e}</Text>)}
            </View>
          ) : null}
          <NBButton title={editingId ? 'Save changes ✓' : '＋ Save to garage'} variant="lime" onPress={() => void save()} />
          {editingId ? (
            <Pressable onPress={resetForm} style={{ alignSelf: 'center', padding: 4 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.muted }}>Cancel edit ✕</Text>
            </Pressable>
          ) : null}
        </NBCard>
      </View>
    </ScrollView>
  );
}
