// Offline catalogue browser (bundled 89k reference DB) — semantic search in
// English/Hindi/Hinglish, faceted filters with cascading make -> model,
// paginated results with why-matched chips. Reference only: nothing here
// touches inventory until the user taps Add to Inventory on a detail screen.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Image, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, F, NBButton, NBCard, NBInput, ScreenHeader, Sticker } from '../components';
import { CategoryBadge } from '../art';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { inr, num } from '../format';
import { normalizeCatalogKey as normalizeCode } from '../db';
import { getInventoryPriceMap, listItems } from '../db';
import {
  getCatalogueFacets, getCatalogueModelsForMake, searchCatalogueOnlineVector, searchCatalogueSemantic,
  type CatalogueFacets,
} from '../catalogue';
import {
  ALL_CATALOGUE_FILTER_KEYS, cataloguePartType, compatSummary, describeCatalogueEmptySearch, extractCatalogueTextFilters, resolveCatalogueFilters,
  type AppliedCatalogueFilter, type CatalogueFilterKey, type CatalogueFilters, type CataloguePart, type ScoredPart,
} from '../semantic';

const PAGE = 40;
const EXAMPLES = ['Swift ke brake pad', 'Creta ka aage wala shocker', 'front shock absorber', 'brek pad swift', 'innova clutch plate', '2018 Swift brake pad Bosch'];

export function CatalogueScreen({ params }: { params?: { query?: string } }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState(params?.query || '');
  const [debounced, setDebounced] = useState(params?.query || '');
  // Shared filters live in the store so Inventory catalogue hits and the
  // scanner waterfall respect exactly the same Year/Type/Model/brands.
  const explicitFilters = store.catalogueFilters;
  const [dismissedParsed, setDismissedParsed] = useState<string[]>([]);
  const [facets, setFacets] = useState<CatalogueFacets>({
    categories: [], types: [], brands: [], partBrands: [], makes: [], vehicleBrands: [], models: [], years: [], fuels: [],
  });
  const [models, setModels] = useState<string[]>([]);
  const [results, setResults] = useState<ScoredPart[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [onlineHits, setOnlineHits] = useState(0);
  const stockKeysRef = useRef<Set<string>>(new Set());
  const priceMapRef = useRef<Map<string, { sellingPrice: number; qty: number; itemId: string }>>(new Map());
  const offsetRef = useRef(0);
  const genRef = useRef(0);

  const catStatus = store.catalogueStatus;
  const ready = catStatus.stage === 'ready';

  // Debounce typing (low-end friendly; search itself is indexed + capped).
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 350);
    return () => clearTimeout(t);
  }, [query]);

  // Facets + stock keys once the catalogue is ready.
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    void getCatalogueFacets().then((f) => { if (alive) setFacets(f); }).catch(() => undefined);
    void listItems({}).then((items) => {
      const keys = new Set<string>();
      for (const it of items) {
        [it.sku, it.oem, it.barcode].forEach((v) => { const n = normalizeCode(v || ''); if (n) keys.add(n); });
      }
      stockKeysRef.current = keys;
    }).catch(() => undefined);
    void getInventoryPriceMap().then((m) => { priceMapRef.current = m || new Map(); }).catch(() => undefined);
    return () => { alive = false; };
  }, [ready]);

  // Cascading models for the selected vehicle brand (make).
  const vehicleBrandFilter = explicitFilters.vehicleBrand || '';
  useEffect(() => {
    if (!vehicleBrandFilter) { setModels([]); return; }
    let alive = true;
    void getCatalogueModelsForMake(vehicleBrandFilter).then((ms) => { if (alive) setModels(ms); }).catch(() => undefined);
    return () => { alive = false; };
  }, [vehicleBrandFilter]);

  const knownValues = useMemo(() => ({
    partBrands: facets.partBrands, types: facets.types, vehicleBrands: facets.vehicleBrands, models: facets.models,
  }), [facets]);
  const textExtraction = useMemo(
    () => extractCatalogueTextFilters(debounced, knownValues),
    [debounced, knownValues],
  );
  const resolvedFilters = useMemo(
    () => resolveCatalogueFilters(explicitFilters, textExtraction.filters, dismissedParsed),
    [explicitFilters, textExtraction, dismissedParsed],
  );

  const runSearch = useCallback(async (q: string, off: number, append: boolean) => {
    const gen = ++genRef.current;
    if (append) setLoadingMore(true); else setLoading(true);
    try {
      const res = await searchCatalogueSemantic(q, {
        limit: PAGE, offset: off,
        catalogueFilters: explicitFilters,
        dismissedParsedFilters: dismissedParsed,
        inStockKeys: stockKeysRef.current.size ? stockKeysRef.current : undefined,
        inventoryByCode: priceMapRef.current.size ? priceMapRef.current : undefined,
      });
      if (genRef.current !== gen) return;
      offsetRef.current = off + res.items.length;
      setTotal(res.total);
      setResults((prev) => (append ? [...prev, ...res.items] : res.items));
    } catch {
      if (genRef.current === gen && !append) { setResults([]); setTotal(0); }
    } finally {
      if (genRef.current === gen) { setLoading(false); setLoadingMore(false); }
    }
  }, [explicitFilters, dismissedParsed]);

  useEffect(() => {
    if (!ready) return;
    offsetRef.current = 0;
    void runSearch(debounced, 0, false);
    // Optional online enhancement: never blocks offline results; dormant
    // (returns []) until server embeddings exist. See EMBEDDINGS.md.
    if (debounced.trim()) {
      void searchCatalogueOnlineVector(debounced).then((r) => { if (r.length) setOnlineHits(r.length); }).catch(() => undefined);
    }
  }, [debounced, ready, runSearch]);

  const hasFilters = resolvedFilters.chips.length > 0;
  const clearFilters = () => {
    store.clearCatalogueFilters();
    // Also dismiss text-parsed filters so clearing really clears them while
    // the same words stay in the search box.
    setDismissedParsed([...ALL_CATALOGUE_FILTER_KEYS]);
  };
  const removeChip = (chip: AppliedCatalogueFilter) => {
    if (chip.source === 'explicit') {
      const next: CatalogueFilters = { ...explicitFilters };
      if (chip.key === 'year') { delete next.yearFrom; delete next.yearTo; }
      else if (chip.key === 'type') delete next.type;
      else if (chip.key === 'partBrand') delete next.partBrand;
      else if (chip.key === 'vehicleBrand') delete next.vehicleBrand;
      else if (chip.key === 'model') delete next.model;
      store.setCatalogueFilters(next);
    } else {
      setDismissedParsed((prev) => (prev.includes(chip.key) ? prev : [...prev, chip.key]));
    }
  };
  const setExplicitFilter = (patch: Partial<CatalogueFilters>) => {
    store.setCatalogueFilters({ ...explicitFilters, ...patch });
  };

  const header = (
    <View style={{ paddingHorizontal: 16, paddingTop: 4, gap: 10 }}>
      {!ready ? (
        <NBCard style={{ gap: 8 }}>
          {catStatus.stage === 'extracting' || catStatus.stage === 'validating' ? (
            <>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>
                {catStatus.stage === 'extracting' ? 'Preparing offline catalogue…' : 'Checking catalogue…'}
              </Text>
              <View style={{ height: 18, borderWidth: 3, borderColor: COLORS.black, borderRadius: 10, backgroundColor: COLORS.white, overflow: 'hidden' }}>
                <View style={{ height: '100%', width: `${Math.round(catStatus.progress * 100)}%`, backgroundColor: COLORS.lime }} />
              </View>
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                One-time setup on first launch — about {Math.round(catStatus.progress * 100)}% done. Search works as soon as it finishes.
              </Text>
            </>
          ) : catStatus.stage === 'invalid' ? (
            <>
              <Sticker text="CATALOGUE UNAVAILABLE" variant="red" />
              <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
                {catStatus.error || 'Catalogue file missing/invalid — reinstall the app to restore it.'}
              </Text>
              <NBButton title="↻ Retry catalogue setup" variant="lime" onPress={() => store.catalogueRetry()} />
            </>
          ) : catStatus.stage === 'error' ? (
            <>
              <Sticker text="CATALOGUE ERROR" variant="red" />
              <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>{catStatus.error || 'Catalogue setup failed unexpectedly.'}</Text>
              <NBButton title="↻ Retry catalogue setup" variant="lime" onPress={() => store.catalogueRetry()} />
            </>
          ) : (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <ActivityIndicator size="small" color={COLORS.purple} />
              <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>Preparing offline catalogue…</Text>
            </View>
          )}
        </NBCard>
      ) : null}

      {ready ? (
        <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>
          {loading ? 'Searching…' : `${num(total)} result${total === 1 ? '' : 's'}`}
          {hasFilters ? ` · ${resolvedFilters.chips.map((c) => `${c.label}: ${c.value}`).join(' · ')}` : ''}
        </Text>
      ) : null}

      <NBInput
        value={query}
        onChangeText={(t) => { setQuery(t); if (dismissedParsed.length) setDismissedParsed([]); }}
        placeholder="Search — try “Swift ke brake pad” or a part number…"
        returnKeyType="search"
      />

      <Pressable
        onPress={() => store.navigate('PhotoSearch', {})}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: COLORS.limeSoft, borderWidth: 1.5, borderColor: COLORS.borderSoft, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 11, minHeight: 48 }}
        accessibilityLabel="Photo search"
      >
        <Text style={{ fontSize: 16 }}>📷</Text>
        <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black, flexShrink: 1 }}>Photo search</Text>
        <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, flexShrink: 1 }} numberOfLines={1}>label photo → catalogue match</Text>
      </Pressable>

      {ready && (facets.types.length || facets.categories.length) ? (
        <>
          <YearFilterRow
            years={facets.years}
            value={explicitFilters}
            onSelect={(y) => {
              if (explicitFilters.yearFrom === y && explicitFilters.yearTo === y) {
                const next: CatalogueFilters = { ...explicitFilters };
                delete next.yearFrom; delete next.yearTo;
                store.setCatalogueFilters(next);
              } else {
                setExplicitFilter({ yearFrom: y, yearTo: y });
              }
            }}
          />
          <FilterRow label="TYPE" options={facets.types.length ? facets.types : facets.categories} value={explicitFilters.type || ''} onSelect={(v) => setExplicitFilter({ type: v || undefined })} />
          <FilterRow label="PART BRAND" options={facets.partBrands} value={explicitFilters.partBrand || ''} onSelect={(v) => setExplicitFilter({ partBrand: v || undefined })} />
          <FilterRow label="VEHICLE BRAND" options={facets.vehicleBrands} value={explicitFilters.vehicleBrand || ''} onSelect={(v) => setExplicitFilter({ vehicleBrand: v || undefined, model: undefined })} />
          {facets.fuels && facets.fuels.length ? (
            <FilterRow label="FUEL" options={facets.fuels} value={explicitFilters.fuel || ''} onSelect={(v) => setExplicitFilter({ fuel: v || undefined })} />
          ) : null}
          <FilterRow
            label="MODEL"
            options={vehicleBrandFilter && models.length ? models : facets.models}
            value={explicitFilters.model || ''}
            onSelect={(v) => setExplicitFilter({ model: v || undefined })}
          />
          {resolvedFilters.chips.length ? (
            <View style={{ gap: 5 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.8 }}>FILTERS APPLIED</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {resolvedFilters.chips.map((chip) => (
                  <Chip
                    key={chip.key}
                    label={`${chip.label}: ${chip.value} ✕`}
                    small
                    selected
                    onPress={() => removeChip(chip)}
                  />
                ))}
              </View>
              {resolvedFilters.chips.some((c) => c.source === 'text') ? (
                <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>
                  Text chips were matched from your search words — tap ✕ to undo one.
                </Text>
              ) : null}
            </View>
          ) : null}
          {hasFilters ? (
            <Pressable onPress={clearFilters} style={{ alignSelf: 'flex-start', paddingVertical: 4 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.red }}>✕ Clear all filters</Text>
            </Pressable>
          ) : null}
        </>
      ) : null}

      {ready && onlineHits > 0 ? (
        <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
          Online catalogue also returned {onlineHits} related match(es).
        </Text>
      ) : null}
    </View>
  );

  const emptyState = (<>{ready && !loading ? (
    <View style={{ paddingHorizontal: 16, marginTop: 14, gap: 10 }}>
      <NBCard style={{ gap: 6 }}>
        <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>
          {query.trim() || hasFilters ? 'No matches found' : 'Search 89,084 parts — offline'}
        </Text>
        {query.trim() || hasFilters ? (
          <View style={{ gap: 3 }}>
            {describeCatalogueEmptySearch(resolvedFilters.chips, textExtraction.remainingText).map((line, i) => (
              <Text key={`${i}-${line}`} style={{ fontFamily: i === 0 && line.startsWith('Search text') ? F.bodyBold : F.body, fontSize: 12, color: COLORS.muted }}>{line}</Text>
            ))}
            {!resolvedFilters.chips.length ? (
              <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
                Try fewer words, the exact part number/OEM, or a different spelling — Hindi and Hinglish both work (e.g. “aage wala shocker”).
              </Text>
            ) : null}
            {resolvedFilters.chips.length ? (
              <Pressable onPress={clearFilters} style={{ alignSelf: 'flex-start', paddingVertical: 4 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.red }}>✕ Clear all filters</Text>
              </Pressable>
            ) : null}
          </View>
        ) : (
          <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
            Type in English, Hindi or Hinglish — Hashmi understands vehicle names, positions and common part nicknames. Tap an example:
          </Text>
        )}
        {!query.trim() && !hasFilters ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
            {EXAMPLES.map((ex) => (
              <Chip key={ex} label={ex} small onPress={() => setQuery(ex)} />
            ))}
          </View>
        ) : null}
      </NBCard>
    </View>
  ) : null}</>);

  const renderRow = ({ item }: { item: ScoredPart }) => (
    <CatalogueRow
      scored={item}
      onPress={() => store.navigate('CatalogueDetail', { partId: item.part.id })}
    />
  );

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.bg }}>
      <View style={{ paddingTop: insets.top + 4 }}>
        <ScreenHeader
          title="Offline Catalogue"
          subtitle={ready ? `${num(catStatus.count)} parts · reference only · works offline` : 'Bundled reference library'}
          onBack={store.goBack}
          badge={<Sticker text={ready ? `${num(catStatus.count)}` : '…'} variant="purple" />}
        />
      </View>
      <FlatList
        keyboardShouldPersistTaps="handled"
        data={results}
        keyExtractor={(it, i) => `${it.part.id}-${i}`}
        renderItem={renderRow}
        ListHeaderComponent={header}
        ListEmptyComponent={emptyState}
        contentContainerStyle={{ paddingTop: 4, paddingBottom: 130, gap: 10 }}
        onEndReached={() => {
          if (!loading && !loadingMore && results.length < total) void runSearch(debounced, offsetRef.current, true);
        }}
        onEndReachedThreshold={0.5}
        ListFooterComponent={<>
          {loadingMore ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 14 }}>
              <ActivityIndicator size="small" color={COLORS.purple} />
              <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted }}>Loading more…</Text>
            </View>
          ) : results.length > 0 ? (
            <Text style={{ textAlign: 'center', fontFamily: F.body, fontSize: 11, color: COLORS.muted, paddingVertical: 10 }}>
              Showing {results.length} of {num(total)} matches · tap a part for details & Add to Inventory
            </Text>
          ) : null}
        </>}
        ListHeaderComponentStyle={{}}
      />
      {loading && results.length === 0 ? (
        <View style={{ position: 'absolute', top: '45%', left: 0, right: 0, alignItems: 'center' }} pointerEvents="none">
          <ActivityIndicator size="large" color={COLORS.purple} />
        </View>
      ) : null}
    </View>
  );
}

function FilterRow({ label, options, value, onSelect }: { label: string; options: string[]; value: string; onSelect: (v: string) => void }) {
  const shown = options.slice(0, 40);
  return (
    <View>
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.8, marginBottom: 5 }}>{label}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {shown.map((o) => (
          <Chip key={o} label={o} small selected={value === o} onPress={() => onSelect(value === o ? '' : o)} />
        ))}
        {options.length > shown.length ? (
          <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted, alignSelf: 'center' }}>
            +{options.length - shown.length} more — type to search
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function YearFilterRow({ years, value, onSelect }: { years: number[]; value: CatalogueFilters; onSelect: (y: number) => void }) {
  if (!years.length) return null;
  return (
    <View>
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.8, marginBottom: 5 }}>YEAR</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingRight: 4 }}>
        {years.map((y) => (
          <Chip key={y} label={`${y}`} small selected={value.yearFrom === y && value.yearTo === y} onPress={() => onSelect(y)} />
        ))}
      </ScrollView>
      <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted, marginTop: 4 }}>
        Or type a range in the search box, e.g. “2015-2018” or “2015 onwards”.
      </Text>
    </View>
  );
}

function CatalogueRow({ scored, onPress }: { scored: ScoredPart; onPress: () => void }) {
  const part: CataloguePart = scored.part;
  const [imgBad, setImgBad] = useState(false);
  const perfectFit = scored.reasons.some((r) => r.startsWith('Fits') || r.startsWith('Exact'));
  const fitLine = compatSummary(part) || part.fitmentText || '';
  const typeLabel = cataloguePartType(part);
  return (
    <Pressable onPress={onPress} style={{ paddingHorizontal: 16 }} accessibilityLabel={`Catalogue part ${part.name}`}>
      <NBCard style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start', padding: 12 }}>
        {part.imageUrl && !imgBad ? (
          <Image
            source={{ uri: part.imageUrl }}
            style={{ width: 84, height: 84, borderRadius: 16, backgroundColor: COLORS.bg }}
            resizeMode="cover"
            onError={() => setImgBad(true)}
          />
        ) : (
          <View style={{ width: 84, height: 84, borderRadius: 16, backgroundColor: COLORS.limeSoft, alignItems: 'center', justifyContent: 'center' }}>
            <CategoryBadge category={typeLabel || 'PART'} size={62} />
          </View>
        )}
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }} numberOfLines={2}>{part.name || 'Unnamed part'}</Text>
          {part.brand ? (
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }} numberOfLines={1}>{part.brand}</Text>
          ) : null}
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>
            {[part.oem ? `OEM ${part.oem}` : '', part.partNumber ? `#${part.partNumber}` : ''].filter(Boolean).join(' · ')}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
            {perfectFit ? (
              <View style={{ backgroundColor: COLORS.lime, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.black }}>✓ Perfect fit</Text>
              </View>
            ) : scored.reasons[0] ? (
              <View style={{ backgroundColor: COLORS.bg, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.black }} numberOfLines={1}>{scored.reasons[0]}</Text>
              </View>
            ) : null}
            {typeLabel ? (
              <View style={{ backgroundColor: COLORS.bg, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted }} numberOfLines={1}>{typeLabel}</Text>
              </View>
            ) : null}
          </View>
          {scored.inStockLabel ? (
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.purple }} numberOfLines={1}>● In stock with you</Text>
          ) : fitLine ? (
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>{fitLine}</Text>
          ) : null}
        </View>
        <View style={{ alignItems: 'flex-end', justifyContent: 'space-between', gap: 8, flexShrink: 0 }}>
          {scored.inventoryPrice !== undefined ? (
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }} numberOfLines={1}>{inr(scored.inventoryPrice)}</Text>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 9, color: COLORS.purple }}>YOUR PRICE{scored.inventoryQty !== undefined ? ` · ${scored.inventoryQty} in stock` : ''}</Text>
              {part.price > 0 && part.price !== scored.inventoryPrice ? (
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, textDecorationLine: 'line-through' }}>{inr(part.price)}</Text>
              ) : null}
            </View>
          ) : part.price > 0 ? (
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }} numberOfLines={1}>{inr(part.price)}</Text>
              {part.mrp > part.price ? (
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, textDecorationLine: 'line-through' }}>{inr(part.mrp)}</Text>
              ) : null}
            </View>
          ) : (
            <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.muted }}>price —</Text>
          )}
          <NBButton
            title="Add +"
            variant={scored.inventoryPrice !== undefined ? 'lime' : 'black'}
            small
            onPress={onPress}
            style={{ paddingHorizontal: 16 }}
            textStyle={{ fontSize: 12 }}
            accessibilityLabel={`Add ${part.name || 'part'} to inventory`}
          />
        </View>
      </NBCard>
    </Pressable>
  );
}
