// ── Catalogue home panels (v1.2.1+): vehicle browse, quick chips, saved ─────
// Compact, non-scrolling-wall entry points for the full catalogue:
//   VehicleBrowser  — Make → Model → Year → Category cascade, options only
//                     those that exist for the current selection, with real
//                     part counts, searchable + paged (never a giant list).
//   QuickChipsRow   — one-tap common part types / symptoms, capped with More.
//   SavedPartsPanel — favourites + recently viewed, clearable, honest empties.
// All selections flow through the store's catalogue filters, so results use
// the normal Search v2 (+ optional MiniLM rerank) pipeline and gates.

import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { Chip, F, NBButton, NBCard } from '../components';
import { COLORS } from '../constants';
import {
  availableQuickPartTypes, chipQuery, filterOptions, pageOptions, splitChips,
  UNKNOWN_FITMENT_NOTE, QUICK_SYMPTOMS, type BrowseOption,
} from '../catalogueBrowse';
import { getBrowseCategories, getBrowseMakes, getBrowseModels, getBrowseYears } from '../catalogue';
import type { SavedPartRef } from '../localLists';

const OPTION_PAGE = 18;

function SectionLabel({ text, right }: { text: string; right?: React.ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
      <Text numberOfLines={1} style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.8, flexShrink: 1, minWidth: 0 }}>{text}</Text>
      {right}
    </View>
  );
}

function OptionChips({ options, value, onPick, emptyHint }: { options: BrowseOption[]; value: string; onPick: (v: string) => void; emptyHint: string }) {
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(0);
  const filtered = useMemo(() => filterOptions(options, term), [options, term]);
  const shown = useMemo(() => pageOptions(filtered, page, OPTION_PAGE), [filtered, page]);
  useEffect(() => { setPage(0); }, [term, options.length]);
  if (!options.length) {
    return <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{emptyHint}</Text>;
  }
  return (
    <View style={{ gap: 6 }}>
      {options.length > OPTION_PAGE ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z'].map((letter) => (
            <Chip key={`l-${letter}`} label={letter} small selected={term === letter} onPress={() => setTerm(term === letter ? '' : letter)} />
          ))}
        </ScrollView>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {shown.map((o) => (
          <Chip
            key={`o-${o.value}`}
            label={o.count > 0 ? `${o.value} · ${o.count}` : o.value}
            small
            selected={value === o.value}
            onPress={() => onPick(value === o.value ? '' : o.value)}
          />
        ))}
      </View>
      {filtered.length > shown.length ? (
        <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
          <Pressable onPress={() => setPage((p) => p + 1)} accessibilityLabel="Show more options">
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>▾ Show more …</Text>
          </Pressable>
          <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>{shown.length} of {filtered.length}</Text>
        </View>
      ) : null}
      {term && !filtered.length ? (
        <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>Nothing starting with “{term}”.</Text>
      ) : null}
    </View>
  );
}

export function VehicleBrowser({
  selection, onSelect, onClear, onOpenCategory,
}: {
  selection: { make?: string; model?: string; year?: number };
  onSelect: (patch: { make?: string; model?: string; year?: number }) => void;
  onClear: () => void;
  onOpenCategory: (category: string) => void;
}) {
  const [makes, setMakes] = useState<BrowseOption[]>([]);
  const [models, setModels] = useState<BrowseOption[]>([]);
  const [years, setYears] = useState<BrowseOption[]>([]);
  const [cats, setCats] = useState<BrowseOption[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    setBusy(true);
    void getBrowseMakes().then((m) => { if (alive) setMakes(m); }).catch(() => undefined).finally(() => { if (alive) setBusy(false); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    if (!selection.make) { setModels([]); setYears([]); return () => { alive = false; }; }
    void getBrowseModels(selection.make).then((m) => { if (alive) setModels(m); }).catch(() => undefined);
    return () => { alive = false; };
  }, [selection.make]);

  useEffect(() => {
    let alive = true;
    if (!selection.make) { setYears([]); setCats([]); return () => { alive = false; }; }
    void getBrowseYears(selection.make, selection.model).then((y) => { if (alive) setYears(y); }).catch(() => undefined);
    return () => { alive = false; };
  }, [selection.make, selection.model]);

  useEffect(() => {
    let alive = true;
    void getBrowseCategories({ make: selection.make, model: selection.model, year: selection.year })
      .then((c) => { if (alive) setCats(c); }).catch(() => undefined);
    return () => { alive = false; };
  }, [selection.make, selection.model, selection.year]);

  const vehicleChips = [selection.make, selection.model, selection.year ? String(selection.year) : ''].filter(Boolean) as string[];

  return (
    <NBCard style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <Text style={{ fontFamily: F.black, fontSize: 14, color: COLORS.black }}>Browse by vehicle</Text>
        {vehicleChips.length ? (
          <Pressable onPress={onClear} accessibilityLabel="Clear vehicle selection">
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.red }}>✕ Clear</Text>
          </Pressable>
        ) : null}
      </View>

      {vehicleChips.length ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {selection.make ? <Chip label={`${selection.make} ✕`} small selected onPress={() => onSelect({ make: '', model: '', year: undefined })} /> : null}
          {selection.model ? <Chip label={`${selection.model} ✕`} small selected onPress={() => onSelect({ model: '', year: undefined })} /> : null}
          {selection.year ? <Chip label={`${selection.year} ✕`} small selected onPress={() => onSelect({ year: undefined })} /> : null}
        </View>
      ) : null}

      {busy && !makes.length ? (
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <ActivityIndicator size="small" color={COLORS.black} />
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>Reading vehicle list…</Text>
        </View>
      ) : null}

      <SectionLabel text="1 · MAKE" />
      <OptionChips
        options={makes}
        value={selection.make || ''}
        onPick={(v) => onSelect({ make: v, model: '', year: undefined })}
        emptyHint="This catalogue has no vehicle fitment table — use categories or search instead."
      />

      {selection.make ? (
        <>
          <SectionLabel text="2 · MODEL" />
          <OptionChips options={models} value={selection.model || ''} onPick={(v) => onSelect({ model: v, year: undefined })} emptyHint="No models listed for this make." />
        </>
      ) : null}

      {selection.make && years.length ? (
        <>
          <SectionLabel text="3 · YEAR" right={<Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>optional</Text>} />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingRight: 4 }}>
            {years.slice(0, 40).map((y) => (
              <Chip
                key={`y-${y.value}`}
                label={y.value}
                small
                selected={String(selection.year || '') === y.value}
                onPress={() => onSelect({ year: String(selection.year || '') === y.value ? undefined : Number(y.value) })}
              />
            ))}
          </ScrollView>
        </>
      ) : null}

      {cats.length ? (
        <>
          <SectionLabel text={`4 · CATEGORY${vehicleChips.length ? ' for this vehicle' : ''}`} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {cats.slice(0, OPTION_PAGE).map((c) => (
              <Chip key={`c-${c.value}`} label={`${c.value} · ${c.count}`} small onPress={() => onOpenCategory(c.value)} />
            ))}
          </View>
        </>
      ) : null}

      <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>{UNKNOWN_FITMENT_NOTE}</Text>
    </NBCard>
  );
}

/**
 * One-tap chips: TOP MODELS and TOP PART TYPES derived from real catalogue
 * frequency (passed in by the screen — never hardcoded), plus symptom
 * shortcuts. A chip is just a search query, so it goes through the same gated
 * Search v2 (+ MiniLM rerank) pipeline: it can never bypass the part-type gate
 * or exact-code pinning. The active chip is shown selected and removable.
 */
export function QuickChipsRow({
  vehicle, onPick, topModels = [], topTypes = [], activeQuery = '',
}: {
  vehicle: { make?: string; model?: string };
  onPick: (query: string) => void;
  topModels?: { value: string; count: number }[];
  topTypes?: { value: string; count: number }[];
  activeQuery?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const types = useMemo(() => (topTypes.length ? topTypes.map((t) => t.value) : availableQuickPartTypes()), [topTypes]);
  const { shown, more } = useMemo(() => splitChips(types), [types]);
  const modelChips = topModels.slice(0, 6);
  const active = (activeQuery || '').trim().toLowerCase();
  return (
    <View style={{ gap: 8 }}>
      {modelChips.length ? (
        <View style={{ gap: 5 }}>
          <SectionLabel text="TOP MODELS IN THIS CATALOGUE" />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8, paddingRight: 4 }}>
            {modelChips.map((m) => (
              <Chip
                key={`m-${m.value}`}
                label={`${m.value} · ${m.count}`}
                small
                selected={active === chipQuery('', { model: m.value }).trim().toLowerCase() || active === m.value.toLowerCase()}
                onPress={() => onPick(chipQuery('', { model: m.value }).trim() || m.value)}
              />
            ))}
          </ScrollView>
        </View>
      ) : null}

      <View style={{ gap: 5 }}>
        <SectionLabel text={`TOP PART TYPES${vehicle.model ? ` · ${vehicle.model}` : ''}`} />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8, paddingRight: 4 }}>
          {(expanded ? [...shown, ...more] : shown).map((t) => (
            <Chip
              key={`q-${t}`}
              label={t}
              small
              selected={active === chipQuery(t, vehicle).trim().toLowerCase()}
              onPress={() => onPick(active === chipQuery(t, vehicle).trim().toLowerCase() ? '' : chipQuery(t, vehicle))}
            />
          ))}
          {!expanded && more.length ? <Chip label={`+${more.length} more`} small onPress={() => setExpanded(true)} /> : null}
        </ScrollView>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8, paddingRight: 4 }}>
        {QUICK_SYMPTOMS.map((sym) => (
          <Chip
            key={`s-${sym}`}
            label={`💬 ${sym}`}
            small
            selected={active === sym.toLowerCase()}
            onPress={() => onPick(active === sym.toLowerCase() ? '' : sym)}
          />
        ))}
      </ScrollView>
    </View>
  );
}

export function SavedPartsPanel({
  favourites, recentlyViewed, onOpen, onClearFavourites, onClearViewed,
}: {
  favourites: SavedPartRef[];
  recentlyViewed: SavedPartRef[];
  onOpen: (id: string) => void;
  onClearFavourites: () => void;
  onClearViewed: () => void;
}) {
  return (
    <NBCard style={{ gap: 12 }}>
      <View style={{ gap: 6 }}>
        <SectionLabel
          text={`★ FAVOURITES${favourites.length ? ` · ${favourites.length}` : ''}`}
          right={favourites.length ? <Pressable onPress={onClearFavourites} accessibilityLabel="Clear favourites"><Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.red }}>Clear</Text></Pressable> : undefined}
        />
        {favourites.length ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {favourites.map((f) => (
              <Chip key={`f-${f.id}`} label={f.name} small onPress={() => onOpen(f.id)} />
            ))}
          </View>
        ) : (
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
            No favourites yet — tap ☆ on any part to pin it here.
          </Text>
        )}
      </View>

      <View style={{ gap: 6 }}>
        <SectionLabel
          text="RECENTLY VIEWED"
          right={recentlyViewed.length ? <Pressable onPress={onClearViewed} accessibilityLabel="Clear recently viewed"><Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.red }}>Clear</Text></Pressable> : undefined}
        />
        {recentlyViewed.length ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {recentlyViewed.map((f) => (
              <Chip key={`v-${f.id}`} label={f.name} small onPress={() => onOpen(f.id)} />
            ))}
          </View>
        ) : (
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
            Parts you open will show up here for a one-tap return.
          </Text>
        )}
      </View>
    </NBCard>
  );
}

/** Compact home strip: three one-tap entry points + honest counts. */
export function BrowseEntryRow({
  favourites, onVehicle, onSaved, onPopular, activeTab,
}: {
  favourites: number;
  onVehicle: () => void;
  onSaved: () => void;
  onPopular: () => void;
  activeTab: string;
}) {
  const btn = (label: string, onPress: () => void, active: boolean, a11y: string) => (
    <NBButton title={label} small variant={active ? 'black' : 'white'} onPress={onPress} style={{ flex: 1 }} accessibilityLabel={a11y} />
  );
  return (
    <View style={{ flexDirection: 'row', gap: 8 }}>
      {btn('🚗 Vehicle', onVehicle, activeTab === 'vehicle', 'Browse by vehicle')}
      {btn(`★ Saved${favourites ? ` · ${favourites}` : ''}`, onSaved, activeTab === 'saved', 'Favourites and recently viewed')}
      {btn('🔥 Popular', onPopular, activeTab === 'popular', 'Popular categories')}
    </View>
  );
}
