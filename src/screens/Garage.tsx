// Vehicle garage — v1.2.7 rewrite.
//
// What changed and why:
//   * The old garage only really worked for the one car in its own list because
//     the make/model fields were free text and the parts list came from a single
//     compatibility filter. The catalogue knows 337 vehicles plus every model
//     named in fitment text, so the pickers now come from the catalogue itself:
//     make → model → (generation/type, only when the catalogue states one) →
//     year → fuel.
//   * Saving several cars and switching between them is one tap (`selected`).
//   * The selected car shows ALL its parts category-wise with real counts
//     (cached, bounded query). Tapping a category opens the paged catalogue list.
//   * Fitment is honest: verified/parsed rows are “fits”; title-only matches go
//     into a separate “May fit — check before selling” section and are never
//     mixed in with the verified list.
//
// Everything the old screen did is still here: customer name, the stock count
// per vehicle, edit, remove, and the one-tap jump into fitting parts.

import { useCallback, useEffect, useMemo, useState } from 'react';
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
import { getBrowseMakes, getBrowseModels, getBrowseCategories } from '../catalogue';
import {
  GARAGE_MAX_VEHICLES, MAY_FIT_HELP, MAY_FIT_LABEL, categoryCountRows, garageLabel,
  garagePartsHeading, garageSubtitle, generationOptions,
} from '../garageModels';
import type { Item } from '../types';

const STORAGE_KEY = 'garage_vehicles_v1';
const SELECTED_KEY = 'garage_selected_v1';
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
  const [selectedId, setSelectedId] = useState('');
  const [editingId, setEditingId] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [generation, setGeneration] = useState('');
  const [year, setYear] = useState('');
  const [fuel, setFuel] = useState('Petrol');
  const [errors, setErrors] = useState<string[]>([]);

  // Catalogue-driven pickers (bounded + cached inside catalogue.ts).
  const [makes, setMakes] = useState<string[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [modelNames, setModelNames] = useState<string[]>([]);
  const [pickerBusy, setPickerBusy] = useState(false);

  // Category counts for the selected car.
  const [cats, setCats] = useState<{ value: string; count: number }[]>([]);
  const [catsBusy, setCatsBusy] = useState(false);

  const ready = store.catalogueStatus.stage === 'ready';

  const load = useCallback(async () => {
    const [raw, sel] = await Promise.all([
      getSetting(STORAGE_KEY, '[]').catch(() => '[]'),
      getSetting(SELECTED_KEY, '').catch(() => ''),
    ]);
    const list = parseStored(raw);
    setVehicles(list);
    setSelectedId(list.some((v) => v.id === sel) ? sel : (list[0] ? list[0].id : ''));
    const items = await listItems({}).catch(() => [] as Item[]);
    const counts: Record<string, number> = {};
    for (const v of list) counts[v.id] = items.filter((i) => garageFitsInventoryItem(v, i)).length;
    setStockCounts(counts);
    setLoaded(true);
  }, []);

  useEffect(() => { void load(); }, [load, store.version]);

  // Makes/models come from the catalogue (all 337 vehicles), never free text only.
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    setPickerBusy(true);
    void getBrowseMakes()
      .then((rows) => { if (alive) setMakes(rows.map((r) => r.value).filter(Boolean)); })
      .catch(() => undefined)
      .finally(() => { if (alive) setPickerBusy(false); });
    return () => { alive = false; };
  }, [ready]);

  useEffect(() => {
    const m = make.trim();
    if (!ready || !m) { setModels([]); setModelNames([]); return; }
    let alive = true;
    setPickerBusy(true);
    void getBrowseModels(m)
      .then((rows) => {
        if (!alive) return;
        const names = rows.map((r) => r.value).filter(Boolean);
        setModels(names);
        setModelNames(names);
      })
      .catch(() => undefined)
      .finally(() => { if (alive) setPickerBusy(false); });
    return () => { alive = false; };
  }, [make, ready]);

  const selected = useMemo(() => vehicles.find((v) => v.id === selectedId) || null, [vehicles, selectedId]);

  // Category-wise counts for the selected car (real counts, bounded, cached).
  useEffect(() => {
    if (!ready || !selected) { setCats([]); return; }
    let alive = true;
    setCatsBusy(true);
    void getBrowseCategories({ make: selected.make, model: selected.model, year: selected.year })
      .then((rows) => { if (alive) setCats(rows.map((r) => ({ value: r.value, count: r.count })).filter((r) => r.count > 0)); })
      .catch(() => { if (alive) setCats([]); })
      .finally(() => { if (alive) setCatsBusy(false); });
    return () => { alive = false; };
  }, [ready, selected]);

  const categoryRows = useMemo(() => categoryCountRows(cats), [cats]);
  const totalCatalogueParts = useMemo(() => cats.reduce((n, c) => n + (Number(c.count) || 0), 0), [cats]);

  const persist = useCallback(async (next: GarageVehicle[]) => {
    setVehicles(next);
    await setSetting(STORAGE_KEY, JSON.stringify(next)).catch(() => undefined);
  }, []);

  const selectVehicle = useCallback((v: GarageVehicle) => {
    setSelectedId(v.id);
    void setSetting(SELECTED_KEY, v.id).catch(() => undefined);
    // One-tap switch: the shared catalogue filters follow the car immediately.
    store.setCatalogueFilters(garageCatalogueFilters(v));
    store.toast(`${[v.make, v.model].filter(Boolean).join(' ')} selected`);
  }, [store]);

  const resetForm = () => {
    setEditingId('');
    setCustomerName('');
    setMake('');
    setModel('');
    setGeneration('');
    setYear('');
    setFuel('Petrol');
    setErrors([]);
  };

  const save = useCallback(async () => {
    const errs = validateGarageVehicle({ make, model, year: year.trim() || undefined, fuel });
    setErrors(errs);
    if (errs.length) return;
    // Generation is only stored when the catalogue actually lists one for the
    // model — never invented, never defaulted.
    const gen = generationOptions(model, modelNames).includes(generation) ? generation : '';
    const id = editingId || `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const v = normalizeGarageVehicle({ make, model, year: year.trim() || undefined, fuel, customerName, generation: gen }, id);
    const next = editingId ? vehicles.map((x) => (x.id === id ? v : x)) : [v, ...vehicles];
    await persist(next);
    if (!selectedId) { setSelectedId(v.id); void setSetting(SELECTED_KEY, v.id).catch(() => undefined); }
    resetForm();
    store.toast(editingId ? 'Vehicle updated ✓' : 'Vehicle saved to garage ✓');
    void load();
  }, [make, model, generation, modelNames, year, fuel, customerName, editingId, vehicles, selectedId, persist, store, load]);

  const remove = useCallback(async (id: string) => {
    const next = vehicles.filter((v) => v.id !== id);
    await persist(next);
    if (editingId === id) resetForm();
    if (selectedId === id) {
      const fallback = next[0] ? next[0].id : '';
      setSelectedId(fallback);
      void setSetting(SELECTED_KEY, fallback).catch(() => undefined);
    }
    store.toast('Vehicle removed from garage');
  }, [vehicles, persist, editingId, selectedId, store]);

  const startEdit = (v: GarageVehicle) => {
    setEditingId(v.id);
    setCustomerName(v.customerName || '');
    setMake(v.make);
    setModel(v.model);
    setGeneration(v.generation || '');
    setYear(v.year ? String(v.year) : '');
    setFuel(v.fuel || 'Petrol');
    setErrors([]);
  };

  const openCategory = (v: GarageVehicle, category: string) => {
    store.setCatalogueFilters(garageCatalogueFilters(v));
    store.navigate('Catalogue', { query: '', category } as never);
  };

  const fittingParts = (v: GarageVehicle) => {
    store.setCatalogueFilters(garageCatalogueFilters(v));
    store.navigate('Catalogue', { query: '' });
    store.toast(`Showing parts that fit ${[v.make, v.model].filter(Boolean).join(' ')}${v.year ? ` ${v.year}` : ''}`);
  };

  const genChoices = generationOptions(model, modelNames);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }}
      contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 86 }}>
      <ScreenHeader
        title="Vehicle Garage"
        subtitle={ready ? `Any of the ${makes.length || 337} catalogue cars · one tap to its parts` : 'Save cars · pickers need the offline catalogue'}
        onBack={store.goBack}
        badge={<Sticker text={`${vehicles.length}`} variant="lime" />}
      />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        {loaded && vehicles.length === 0 ? (
          <NBCard style={{ gap: 8, alignItems: 'center' }}>
            <Text style={{ fontSize: 34 }}>🚗</Text>
            <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black, textAlign: 'center' }}>No cars saved yet</Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, textAlign: 'center' }}>
              Pick the make and model from the catalogue below — any car it covers, not just one. Then one tap shows every part that fits, category-wise.
            </Text>
          </NBCard>
        ) : null}

        {/* ── saved cars: one-tap switch ─────────────────────────────────── */}
        {vehicles.map((v) => {
          const active = v.id === selectedId;
          return (
            <NBCard key={v.id} style={{ gap: 8, borderColor: active ? COLORS.black : COLORS.borderSoft }}>
              <Pressable onPress={() => selectVehicle(v)} accessibilityLabel={`Use ${[v.make, v.model].filter(Boolean).join(' ')}`}>
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ fontFamily: F.black, fontSize: 17, color: COLORS.black }} numberOfLines={2}>
                      {garageLabel(v)}
                    </Text>
                    <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }} numberOfLines={2}>
                      {[v.customerName, garageSubtitle(v)].filter(Boolean).join(' · ')}
                    </Text>
                  </View>
                  <View style={{ alignItems: 'flex-end', gap: 4 }}>
                    {active ? <Sticker text="SELECTED" variant="lime" /> : <Sticker text="TAP TO USE" variant="white" />}
                    <Sticker text={`${stockCounts[v.id] ?? 0} IN STOCK`} variant={stockCounts[v.id] ? 'lime' : 'white'} />
                  </View>
                </View>
              </Pressable>
              <NBButton title="All its parts →" variant="lime" onPress={() => fittingParts(v)} style={{ minHeight: 48 }} />
              <View style={{ flexDirection: 'row', gap: 14 }}>
                <Pressable onPress={() => startEdit(v)} style={{ paddingVertical: 4 }}>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>✎ Edit</Text>
                </Pressable>
                <Pressable onPress={() => void remove(v.id)} style={{ paddingVertical: 4 }}>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.red }}>🗑 Remove</Text>
                </Pressable>
              </View>
            </NBCard>
          );
        })}

        {/* ── selected car → category counts ─────────────────────────────── */}
        {selected ? (
          <NBCard style={{ gap: 8 }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>ALL PARTS FOR THIS CAR</Text>
            <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>
              {garagePartsHeading(selected, totalCatalogueParts)}
            </Text>
            {catsBusy && !categoryRows.length ? (
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>Counting parts by category…</Text>
            ) : null}
            {!catsBusy && !categoryRows.length ? (
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                The catalogue records no parts for this car yet. Search by OEM or part number instead — we will not list parts that merely look similar.
              </Text>
            ) : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {categoryRows.map((c) => (
                <Chip key={c.category} label={c.label} small onPress={() => openCategory(selected, c.category)} />
              ))}
            </View>
            {categoryRows.length ? (
              <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>
                Counts are real catalogue counts for this car. Tapping a category opens the paged list (30 at a time).
              </Text>
            ) : null}

            {/* Honest bucket: parts that only MENTION this car. */}
            <View style={{ gap: 4, borderTopWidth: 1.5, borderTopColor: COLORS.borderSoft, paddingTop: 8 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.purple, letterSpacing: 0.6 }}>{MAY_FIT_LABEL.toUpperCase()}</Text>
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{MAY_FIT_HELP}</Text>
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                Parts whose title only mentions {[selected.make, selected.model].filter(Boolean).join(' ')} are listed there, in their own section —
                never mixed into the verified list and never hidden.
              </Text>
            </View>
          </NBCard>
        ) : null}

        {/* ── add / edit a car ──────────────────────────────────────────── */}
        <NBCard style={{ gap: 10 }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>
            {editingId ? 'EDIT VEHICLE' : 'ADD A CAR'}
          </Text>
          <NBInput label="Customer name (optional)" value={customerName} onChangeText={setCustomerName} placeholder="Who owns this car?" />

          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black, letterSpacing: 0.6 }}>MAKE</Text>
          {makes.length ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
              {makes.slice(0, 40).map((m) => (
                <Chip key={m} label={m} small selected={make === m} onPress={() => { setMake(m); setModel(''); setGeneration(''); }} />
              ))}
            </ScrollView>
          ) : null}
          <NBInput label="Vehicle brand *" value={make} onChangeText={(t) => { setMake(t); setModel(''); }} placeholder="Maruti Suzuki" hint={ready ? 'Pick a chip above or type it.' : 'Catalogue not ready — type the brand.'} />

          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black, letterSpacing: 0.6 }}>MODEL</Text>
          {models.length ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
              {models.slice(0, 60).map((m) => (
                <Chip key={m} label={m} small selected={model === m} onPress={() => { setModel(m); setGeneration(''); }} />
              ))}
            </ScrollView>
          ) : null}
          <NBInput label="Model *" value={model} onChangeText={setModel} placeholder="Swift Dzire" hint={pickerBusy ? 'Loading models…' : undefined} />

          {genChoices.length ? (
            <View>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black, letterSpacing: 0.6, marginBottom: 5 }}>GENERATION / TYPE</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {genChoices.map((g) => (
                  <Chip key={g} label={g} small selected={generation === g} onPress={() => setGeneration(generation === g ? '' : g)} />
                ))}
              </View>
            </View>
          ) : model.trim() ? (
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
              The catalogue does not state a generation/type for this model, so it stays unknown rather than guessed.
            </Text>
          ) : null}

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
          <NBButton
            title={editingId ? 'Save changes ✓' : `＋ Save to garage (${vehicles.length}/${GARAGE_MAX_VEHICLES})`}
            variant="lime"
            onPress={() => void save()}
          />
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
