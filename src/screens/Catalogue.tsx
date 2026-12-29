// Offline catalogue browser (bundled reference DB) — semantic search in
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
import { inr, num, resolveSellingPrice } from '../format';
import { normalizeCatalogKey as normalizeCode } from '../db';
import { getInventoryPriceMap, listItems } from '../db';
import {
  getBrowseCategories, getCatalogueFacets, getCategoryQuality, getTopChips, getCatalogueModelsForMake, searchCatalogueOnlineVector, searchCatalogueSemantic,

  type CatalogueFacets,
} from '../catalogue';
import { getRecentSearches, popularSearchOrder, recentSearchOrder, recordSearch, type RecentSearchEntry } from '../recentSearches';
import {
  ALL_CATALOGUE_FILTER_KEYS, cataloguePartType, compatSummary, describeCatalogueEmptySearch, extractCatalogueTextFilters, isPlaceholderImageUrl, resolveCatalogueFilters, suggestQueryAlternatives,
  type AppliedCatalogueFilter, type CatalogueFilterKey, type CatalogueFilters, type CataloguePart, type ScoredPart,
} from '../semantic';
import { defaultEmbeddingEnv, resolveSearchMode, searchModeLabel } from '../embeddings';
import { embeddingStatusLabel, semanticRerankerFor } from '../embeddingSearch';
import { clampPageBounds } from '../catalogueBrowse';
import { FITMENT_NOT_RECORDED } from '../catalogueTaxonomy';
import { isSaved, getFavourites, getRecentlyViewed, toggleFavourite, clearFavourites, clearRecentlyViewed, type SavedPartRef } from '../localLists';
import { BrowseEntryRow, QuickChipsRow, SavedPartsPanel, VehicleBrowser } from './CatalogueBrowsePanel';

const PAGE = clampPageBounds(40, 0).limit;
// Feature 6: active search mode, resolved through the guarded adapter.
// Today's build has no bundled model/runtime, so this honestly reads as the
// offline semantic fallback; it flips automatically if/when a dev build
// bundles the int8 asset (see EMBEDDINGS.md).
const SEARCH_MODE_LABEL = searchModeLabel(resolveSearchMode(defaultEmbeddingEnv()));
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
  // Bug 15: filters start collapsed so results are visible immediately.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [facets, setFacets] = useState<CatalogueFacets>({
    categories: [], types: [], brands: [], partBrands: [], makes: [], vehicleBrands: [], models: [], years: [], fuels: [],
  });
  const [models, setModels] = useState<string[]>([]);
  const [results, setResults] = useState<ScoredPart[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [onlineHits, setOnlineHits] = useState(0);
  const [recentSearches, setRecentSearches] = useState<RecentSearchEntry[]>([]);
  const [searchFocused, setSearchFocused] = useState(false);
  // Feature: all-parts navigation (vehicle cascade / saved / popular panels).
  const [browseTab, setBrowseTab] = useState<'' | 'vehicle' | 'saved' | 'popular'>('');
  const [favourites, setFavourites] = useState<SavedPartRef[]>([]);
  const [recentlyViewed, setRecentlyViewed] = useState<SavedPartRef[]>([]);
  const [popularCats, setPopularCats] = useState<{ value: string; count: number }[]>([]);
  // Chips derived from REAL catalogue frequency (top models + part types).
  const [topChips, setTopChips] = useState<{ models: { value: string; count: number }[]; types: { value: string; count: number }[] }>({ models: [], types: [] });
  // Hidden-bucket reporting (Other-Verify count/%) — shown to the owner only.
  const [quality, setQuality] = useState<{ total: number; otherVerify: number; otherVerifyPct: number; line: string } | null>(null);
  // Feature 6: honest, query-time search mode label (never claims embeddings
  // unless the model + sidecar + guards genuinely passed).
  const [modeLabel, setModeLabel] = useState<string>(SEARCH_MODE_LABEL);
  const stockKeysRef = useRef<Set<string>>(new Set());
  const priceMapRef = useRef<Map<string, { sellingPrice: number; qty: number; itemId: string }>>(new Map());
  const offsetRef = useRef(0);
  const genRef = useRef(0);
  const lastRecordedRef = useRef('');

  const catStatus = store.catalogueStatus;
  const ready = catStatus.stage === 'ready';

  // Search Protocol v2: remember searches that returned results (recent +
  // popular persisted locally; shown when the search box is empty/focused).
  useEffect(() => {
    const q = debounced.trim();
    if (!ready || q.length < 2 || total <= 0) return;
    if (q.toLowerCase() === lastRecordedRef.current) return;
    lastRecordedRef.current = q.toLowerCase();
    void recordSearch(q).then(setRecentSearches).catch(() => undefined);
  }, [debounced, total, ready]);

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
    void getRecentSearches().then((r) => { if (alive) setRecentSearches(r); }).catch(() => undefined);
    void listItems({}).then((items) => {
      const keys = new Set<string>();
      for (const it of items) {
        [it.sku, it.oem, it.barcode].forEach((v) => { const n = normalizeCode(v || ''); if (n) keys.add(n); });
      }
      stockKeysRef.current = keys;
    }).catch(() => undefined);
    void getInventoryPriceMap().then((m) => { priceMapRef.current = m || new Map(); }).catch(() => undefined);
    void getFavourites().then((f) => { if (alive) setFavourites(f); }).catch(() => undefined);
    void getRecentlyViewed().then((v) => { if (alive) setRecentlyViewed(v); }).catch(() => undefined);
    void getBrowseCategories({}).then((c) => { if (alive) setPopularCats(c.slice(0, 8)); }).catch(() => undefined);
    void getTopChips(8).then((c) => { if (alive) setTopChips(c); }).catch(() => undefined);
    void getCategoryQuality().then((q) => { if (alive) setQuality(q); }).catch(() => undefined);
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
  const querySuggestions = useMemo(() => suggestQueryAlternatives(debounced), [debounced]);
  const resolvedFilters = useMemo(
    () => resolveCatalogueFilters(explicitFilters, textExtraction.filters, dismissedParsed),
    [explicitFilters, textExtraction, dismissedParsed],
  );

  const runSearch = useCallback(async (q: string, off: number, append: boolean) => {
    const gen = ++genRef.current;
    if (append) setLoadingMore(true); else setLoading(true);
    try {
      // Feature 6: embeddings only RERANK the Search v2 result set. When the
      // model/sidecar/guards are not all present this is undefined and the
      // v123 ranking is used untouched.
      const bounds = clampPageBounds(PAGE, off);
      const rerank = q.trim().length >= 2 ? await semanticRerankerFor(q).catch(() => undefined) : undefined;
      const res = await searchCatalogueSemantic(q, {
        // No text → paginated SQL browse of the whole (filtered) catalogue, so
        // the home screen always shows real parts with an exact total.
        browseAll: !q.trim(),
        limit: bounds.limit, offset: bounds.offset,
        catalogueFilters: explicitFilters,
        dismissedParsedFilters: dismissedParsed,
        inStockKeys: stockKeysRef.current.size ? stockKeysRef.current : undefined,
        inventoryByCode: priceMapRef.current.size ? priceMapRef.current : undefined,
        rerank,
      });
      if (genRef.current === gen) setModeLabel(embeddingStatusLabel());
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

  // Vehicle-first browse reads/writes the SAME store filters the search path
  // uses, so chips, gate and ranking stay identical whichever entry point ran.
  const vehicleSelection = {
    make: explicitFilters.vehicleBrand || '',
    model: explicitFilters.model || '',
    year: explicitFilters.yearFrom && explicitFilters.yearFrom === explicitFilters.yearTo ? explicitFilters.yearFrom : undefined,
  };
  const applyVehicle = (patch: { make?: string; model?: string; year?: number }) => {
    const next: CatalogueFilters = { ...explicitFilters };
    if (patch.make !== undefined) { if (patch.make) next.vehicleBrand = patch.make; else delete next.vehicleBrand; }
    if (patch.model !== undefined) { if (patch.model) next.model = patch.model; else delete next.model; }
    if (patch.year !== undefined) {
      if (patch.year) { next.yearFrom = patch.year; next.yearTo = patch.year; }
      else { delete next.yearFrom; delete next.yearTo; }
    }
    store.setCatalogueFilters(next);
  };
  const openCategory = (category: string) => {
    setQuery('');
    setDismissedParsed([...ALL_CATALOGUE_FILTER_KEYS]);
    store.setCatalogueFilters({ ...explicitFilters, type: category });
    setBrowseTab('');
  };
  const toggleFav = (ref: { id: string; name?: string }) => {
    void toggleFavourite(ref).then(setFavourites).catch(() => undefined);
  };
  const favouriteIds = new Set(favourites.map((f) => f.id));

  const header = (
    <View style={{ paddingHorizontal: 16, paddingTop: 4, gap: 10 }}>
      {!ready ? (
        <NBCard style={{ gap: 8 }}>
          {catStatus.stage === 'extracting' || catStatus.stage === 'validating' ? (
            <>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>
                {catStatus.stage === 'extracting' ? 'Preparing offline catalogue…' : 'Checking catalogue…'}
              </Text>
              <View style={{ height: 18, borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 999, backgroundColor: COLORS.surface, overflow: 'hidden' }}>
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
              <ActivityIndicator size="small" color={COLORS.black} />
              <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>Preparing offline catalogue…</Text>
            </View>
          )}
        </NBCard>
      ) : null}

      <NBInput
        value={query}
        onFocus={() => setSearchFocused(true)}
        onBlur={() => setSearchFocused(false)}
        onChangeText={(t) => { setQuery(t); if (dismissedParsed.length) setDismissedParsed([]); }}
        placeholder="Search — try “Swift ke brake pad” or a part number…"
        returnKeyType="search"
      />
      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{modeLabel}</Text>

      {/* SEARCH-FIRST HOME (v1.2.1+): the search box + one-tap chips lead;
          category/vehicle browse is secondary, below. Everything here is a
          shortcut into the same gated Search v2 (+ MiniLM rerank) pipeline. */}
      {ready ? (
        <QuickChipsRow vehicle={vehicleSelection} onPick={(q) => setQuery(q)} topModels={topChips.models} topTypes={topChips.types} activeQuery={query.trim()} />
      ) : null}

      {ready ? (
        <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>
          {loading ? 'Searching…' : `${num(total)} result${total === 1 ? '' : 's'}`}
          {hasFilters ? ` · ${resolvedFilters.chips.map((c) => `${c.label}: ${c.value}`).join(' · ')}` : ''}
        </Text>
      ) : null}

      {ready ? (
        <BrowseEntryRow
          favourites={favourites.length}
          activeTab={browseTab}
          onVehicle={() => setBrowseTab(browseTab === 'vehicle' ? '' : 'vehicle')}
          onSaved={() => setBrowseTab(browseTab === 'saved' ? '' : 'saved')}
          onPopular={() => setBrowseTab(browseTab === 'popular' ? '' : 'popular')}
        />
      ) : null}

      {ready && browseTab === 'vehicle' ? (
        <VehicleBrowser
          selection={vehicleSelection}
          onSelect={applyVehicle}
          onClear={() => applyVehicle({ make: '', model: '', year: undefined })}
          onOpenCategory={openCategory}
        />
      ) : null}

      {ready && browseTab === 'saved' ? (
        <SavedPartsPanel
          favourites={favourites}
          recentlyViewed={recentlyViewed}
          onOpen={(id) => store.navigate('CatalogueDetail', { partId: id })}
          onClearFavourites={() => { void clearFavourites().then(() => setFavourites([])).catch(() => undefined); }}
          onClearViewed={() => { void clearRecentlyViewed().then(() => setRecentlyViewed([])).catch(() => undefined); }}
        />
      ) : null}

      {ready && browseTab === 'popular' ? (
        <NBCard style={{ gap: 10 }}>
          <Text style={{ fontFamily: F.black, fontSize: 14, color: COLORS.black }}>Popular right now</Text>
          <View style={{ gap: 6 }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.8 }}>BIGGEST CATEGORIES IN THIS CATALOGUE (live counts)</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {popularCats.length ? popularCats.map((c) => (
                <Chip key={`pc-${c.value}`} label={`${c.value} · ${c.count}`} small onPress={() => openCategory(c.value)} />
              )) : <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>Category counts appear once the catalogue is ready.</Text>}
            </View>
          </View>
          <View style={{ gap: 6 }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.8 }}>YOUR MOST-USED SEARCHES (from this phone)</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {recentSearches.some((e) => e.n >= 2) ? popularSearchOrder(recentSearches).slice(0, 6).map((pq) => (
                <Chip key={`pp-${pq}`} label={pq} small onPress={() => setQuery(pq)} />
              )) : <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>Search a few parts and your most-used searches will appear here.</Text>}
            </View>
          </View>
          <View style={{ gap: 6 }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.8 }}>PARTS YOU OPENED MOST RECENTLY</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {recentlyViewed.length ? recentlyViewed.slice(0, 6).map((v) => (
                <Chip key={`pv-${v.id}`} label={v.name} small onPress={() => store.navigate('CatalogueDetail', { partId: v.id })} />
              )) : <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>Open any part and it lands here for a one-tap return.</Text>}
            </View>
          </View>
          <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>
            Popularity here is only your own device's activity plus live catalogue counts — nothing is invented.
          </Text>
          {quality && quality.total > 0 ? (
            <View style={{ gap: 3 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.8 }}>DATA QUALITY</Text>
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{quality.line}</Text>
              <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>
                Those parts are not deleted: search their exact code or name to reach them.
              </Text>
            </View>
          ) : null}
        </NBCard>
      ) : null}

      {ready && facets.categories.length ? (
        <View style={{ gap: 6 }}>
          <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.muted, letterSpacing: 0.6 }}>CATEGORIES</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8, paddingRight: 4 }}>
            {facets.categories.slice(0, 14).map((cat) => (
              <Pressable
                key={`cat-${cat}`}
                onPress={() => setQuery(cat)}
                accessibilityLabel={`Browse ${cat}`}
                style={{ width: 86, minHeight: 92, borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 16, backgroundColor: COLORS.white, padding: 8, alignItems: 'center', justifyContent: 'center', gap: 6 }}
              >
                <CategoryBadge category={cat} size={42} />
                <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.black, textAlign: 'center' }} numberOfLines={2}>{cat}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      {ready && !query.trim() && !hasFilters ? (
        <View style={{ gap: 6 }}>
          <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.muted, letterSpacing: 0.6 }}>POPULAR SEARCHES</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {EXAMPLES.map((ex) => (
              <Chip key={`pop-${ex}`} label={ex} small onPress={() => setQuery(ex)} />
            ))}
          </View>
        </View>
      ) : null}

      {(searchFocused || !query.trim()) && recentSearches.length ? (
        <View style={{ gap: 8 }}>
          <View style={{ gap: 5 }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.8 }}>RECENT SEARCHES</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {recentSearchOrder(recentSearches).slice(0, 5).map((rq) => (
                <Chip key={`r-${rq}`} label={rq} small onPress={() => setQuery(rq)} />
              ))}
            </View>
          </View>
          {recentSearches.some((e) => e.n >= 2) ? (
            <View style={{ gap: 5 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.8 }}>POPULAR</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {popularSearchOrder(recentSearches).slice(0, 5).map((pq) => (
                  <Chip key={`p-${pq}`} label={pq} small onPress={() => setQuery(pq)} />
                ))}
              </View>
            </View>
          ) : null}
        </View>
      ) : null}

      <Pressable
        onPress={() => store.navigate('PhotoSearch', {})}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: COLORS.limeSoft, borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 11, minHeight: 48 }}
        accessibilityLabel="Photo search"
      >
        <Text style={{ fontSize: 16 }}>📷</Text>
        <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black, flexShrink: 1 }}>Photo search</Text>
        <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, flexShrink: 1 }} numberOfLines={1}>label photo → catalogue match</Text>
      </Pressable>

      {ready && (facets.types.length || facets.categories.length) ? (
        <View style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <NBButton
              title={`Filters${hasFilters ? ` (${resolvedFilters.chips.length})` : ''} ${filtersOpen ? '▴' : '▾'}`}
              variant={hasFilters ? 'black' : 'white'}
              onPress={() => setFiltersOpen((v) => !v)}
              style={{ flex: 1 }}
              accessibilityLabel={hasFilters ? `Filters panel, ${resolvedFilters.chips.length} active` : 'Filters panel'}
            />
            {hasFilters ? (
              <Pressable onPress={clearFilters} style={{ paddingVertical: 6, paddingHorizontal: 4 }} accessibilityLabel="Clear all filters">
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.red }}>✕ Clear</Text>
              </Pressable>
            ) : null}
          </View>
          {filtersOpen ? (
            <NBCard style={{ gap: 12 }}>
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
            </NBCard>
          ) : null}
        </View>
      ) : null}

      {ready && !query.trim() && !hasFilters && results.length > 0 ? (
        <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>Recommended parts</Text>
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
          {query.trim() || hasFilters ? 'No matches found' : ready && catStatus.count ? `Search ${num(catStatus.count)} parts — offline` : 'Search parts — offline'}
        </Text>
        {query.trim() || hasFilters ? (
          <View style={{ gap: 3 }}>
            {describeCatalogueEmptySearch(resolvedFilters.chips, textExtraction.remainingText).map((line, i) => (
              <Text key={`${i}-${line}`} style={{ fontFamily: i === 0 && line.startsWith('Search text') ? F.bodyBold : F.body, fontSize: 12, color: COLORS.muted }}>{line}</Text>
            ))}
            {querySuggestions.length ? (
              <View style={{ gap: 4, marginTop: 2 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted }}>Did you mean:</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {querySuggestions.map((sg) => (
                    <Chip key={`sg-${sg.query}`} label={sg.label} small onPress={() => setQuery(sg.query)} />
                  ))}
                </View>
              </View>
            ) : null}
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
      favourite={favouriteIds.has(item.part.id)}
      onToggleFavourite={() => toggleFav({ id: item.part.id, name: item.part.name || item.part.partNumber || item.part.id })}
      onPress={() => store.navigate('CatalogueDetail', { partId: item.part.id })}
    />
  );

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.bg }}>
      <View style={{ paddingTop: insets.top + 4 }}>
        <ScreenHeader
          title="Find the right part"
          subtitle={ready ? `${num(catStatus.count)} parts · reference only · works offline` : 'Bundled reference library'}
          onBack={store.goBack}
          badge={<Sticker text={ready ? `${num(catStatus.count)}` : '…'} variant="lime" />}
        />
      </View>
      <FlatList
        keyboardShouldPersistTaps="handled"
        data={results}
        keyExtractor={(it, i) => `${it.part.id}-${i}`}
        renderItem={renderRow}
        ListHeaderComponent={header}
        ListEmptyComponent={emptyState}
        contentContainerStyle={{ paddingTop: 4, paddingBottom: insets.bottom + 96, gap: 10 }}
        onEndReached={() => {
          if (!loading && !loadingMore && results.length < total) void runSearch(debounced, offsetRef.current, true);
        }}
        onEndReachedThreshold={0.5}
        ListFooterComponent={<>
          {loadingMore ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 14 }}>
              <ActivityIndicator size="small" color={COLORS.black} />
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
          <ActivityIndicator size="large" color={COLORS.black} />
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

function CatalogueRow({ scored, onPress, favourite, onToggleFavourite }: { scored: ScoredPart; onPress: () => void; favourite?: boolean; onToggleFavourite?: () => void }) {
  const part: CataloguePart = scored.part;
  const [imgBad, setImgBad] = useState(false);
  // Bug 16: "Perfect fit" ONLY when both the model and the explicit part
  // type match (rankCatalogueParts sets this; reasons alone never qualify).
  const perfectFit = scored.perfectFit === true;
  const fitLine = compatSummary(part, scored.matchedModel);
  const typeLabel = cataloguePartType(part);
  const shownImage = part.imageUrl && !imgBad && !isPlaceholderImageUrl(part.imageUrl) ? part.imageUrl : '';
  const codesLine = [part.oem ? `OEM ${part.oem}` : '', part.partNumber ? `#${part.partNumber}` : ''].filter(Boolean).join(' · ');
  return (
    <Pressable onPress={onPress} style={{ paddingHorizontal: 16 }} accessibilityLabel={`Catalogue part ${part.name}`}>
      <NBCard style={{ gap: 10, padding: 12 }}>
        <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
          {shownImage ? (
            <Image
              source={{ uri: shownImage }}
              style={{ width: 64, height: 64, borderRadius: 16, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.borderSoft, flexShrink: 0 }}
              resizeMode="cover"
              onError={() => setImgBad(true)}
            />
          ) : (
            <View style={{ width: 64, height: 64, borderRadius: 16, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.borderSoft, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <CategoryBadge category={typeLabel || part.category || 'PART'} size={48} />
            </View>
          )}
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
              <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black, flex: 1 }} numberOfLines={2}>{part.name || 'Unnamed part'}</Text>
              {onToggleFavourite ? (
                <Pressable
                  onPress={onToggleFavourite}
                  hitSlop={10}
                  accessibilityLabel={favourite ? `Unpin ${part.name || 'part'} from favourites` : `Pin ${part.name || 'part'} to favourites`}
                  style={{ paddingHorizontal: 2 }}
                >
                  <Text style={{ fontSize: 18, color: favourite ? COLORS.black : COLORS.muted }}>{favourite ? '★' : '☆'}</Text>
                </Pressable>
              ) : null}
            </View>
            {part.brand ? (
              <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }} numberOfLines={1}>{part.brand}</Text>
            ) : null}
            {codesLine ? (
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>{codesLine}</Text>
            ) : null}
          </View>
        </View>
        {(perfectFit || typeLabel || scored.reasons[0] || scored.inStockLabel) ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {perfectFit ? (
              <View style={{ backgroundColor: COLORS.lime, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.black }}>✓ Perfect fit</Text>
              </View>
            ) : null}
            {scored.reasons.slice(0, perfectFit ? 1 : 2).map((reason, ri) => (
              <View key={`${reason}-${ri}`} style={{ backgroundColor: COLORS.surface, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.black }} numberOfLines={1}>{reason}</Text>
              </View>
            ))}
            {typeLabel ? (
              <View style={{ backgroundColor: COLORS.surface, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted }} numberOfLines={1}>{typeLabel}</Text>
              </View>
            ) : null}
            {scored.inStockLabel ? (
              <View style={{ backgroundColor: COLORS.lime, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.black }} numberOfLines={1}>● In stock with you</Text>
              </View>
            ) : null}
          </View>
        ) : null}
        {fitLine ? (
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={2}>{fitLine}</Text>
        ) : (
          // Never fabricate fitment: no compat rows and no fitment text is
          // reported plainly (title-derived model hits are labelled separately
          // in the reasons row as unconfirmed).
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>{FITMENT_NOT_RECORDED}</Text>
        )}
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 10 }}>
          <View style={{ flexShrink: 1, minWidth: 0 }}>
            {scored.inventoryPrice !== undefined ? (
              <View>
                <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{inr(resolveSellingPrice(part.price, scored.inventoryPrice))}</Text>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted }} numberOfLines={1}>YOUR PRICE{scored.inventoryQty !== undefined ? ` · ${scored.inventoryQty} in stock` : ''}</Text>
                {part.price > 0 && part.price !== resolveSellingPrice(part.price, scored.inventoryPrice) ? (
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, textDecorationLine: 'line-through' }}>{inr(part.price)}</Text>
                ) : null}
              </View>
            ) : part.price > 0 ? (
              <View>
                <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{inr(resolveSellingPrice(part.price, undefined))}</Text>
                {part.mrp > part.price ? (
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>MRP <Text style={{ textDecorationLine: 'line-through' }}>{inr(part.mrp)}</Text></Text>
                ) : null}
              </View>
            ) : (
              <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.muted }}>price —</Text>
            )}
          </View>
          <NBButton
            title="+"
            variant="lime"
            small
            onPress={onPress}
            style={{ width: 44, height: 44, borderRadius: 22, paddingHorizontal: 0, flexShrink: 0 }}
            textStyle={{ fontSize: 20 }}
            accessibilityLabel={`Add ${part.name || 'part'} to inventory`}
          />
        </View>
      </NBCard>
    </Pressable>
  );
}
