// Offline catalogue browser (bundled reference DB) — semantic search in
// English/Hindi/Hinglish, faceted filters with cascading make -> model,
// paginated results with why-matched chips. Reference only: nothing here
// touches inventory until the user taps Add to Inventory on a detail screen.

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Image, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, F, NBButton, NBCard, NBInput, ScreenHeader, Sticker } from '../components';
import { discountInfo, generationTitle, originBadge } from '../catalogueDetail';
import { rowTitle } from '../catalogueEvidence';
import { readCatalogueSession, saveCatalogueSession, sessionUsable } from '../catalogueSession';
import { CategoryBadge } from '../art';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { compactCount, inr, num, resolveSellingPrice } from '../format';
import { getInventoryMatchesForCodes, getSetting, normalizeCatalogKey as normalizeCode, setSetting } from '../db';
import {
  getBrowseCategories, getCatalogueFacets, getCategoryQuality, getTopChips, getCatalogueModelsForMake, searchCatalogueOnlineVector, searchCatalogueSemantic,

  type CatalogueFacets,
} from '../catalogue';
import { clearRecentSearches, getRecentSearches, popularChips, popularSearchOrder, recentChips, recentSearchOrder, recordSearch, type RecentSearchEntry } from '../recentSearches';
import {
  ALL_CATALOGUE_FILTER_KEYS, cataloguePartType, compatSummary, describeCatalogueEmptySearch, extractCatalogueTextFilters, isPlaceholderImageUrl, resolveCatalogueFilters, suggestQueryAlternatives,
  type AppliedCatalogueFilter, type CatalogueFilterKey, type CatalogueFilters, type CataloguePart, type ScoredPart,
} from '../semantic';
import { defaultEmbeddingEnv, resolveSearchMode, searchModeLabel } from '../embeddings';
import { embeddingStatusLabel, semanticRerankerFor, setEmbeddingsOptIn } from '../embeddingSearch';
import {
  RERANK_UNAVAILABLE_TEXT, applyRerankOutcome, canRerank, clampRerankRows, initialRerankState,
  isCurrentGeneration, persistedValues, readPersisted, rerankBanner, withRerankTimeout,
  type RerankState,
} from '../rerankGuard';
import {
  applyPage, planLoadMore, windowLabel, isStaleResult, nextGeneration, dedupeById,
  ImageBudget, MAX_LIVE_IMAGES, MAX_WINDOW_ROWS, SEARCH_DEBOUNCE_MS, SEARCH_PAGE_SIZE,
  END_REACHED_THRESHOLD, shouldLoadMoreOnEndReached, type WindowState,
} from '../searchWindow';
import { logLocalError } from '../errorLog';
import { ErrorBoundary } from '../ErrorBoundary';
import { FITMENT_NOT_RECORDED } from '../catalogueTaxonomy';
import { isSaved, getFavourites, getRecentlyViewed, toggleFavourite, clearFavourites, clearRecentlyViewed, type SavedPartRef } from '../localLists';
import { copyAndDescribe, copyAccessibilityLabel, primaryCopyTarget } from '../copyCode';
import { BrowseEntryRow, QuickChipsRow, SavedPartsPanel, VehicleBrowser } from './CatalogueBrowsePanel';

// v1.2.5: one page is 30 rows and the screen holds at most MAX_WINDOW_ROWS
// (120) of them — see src/searchWindow.ts. The old code requested 40 per page
// and appended forever, which is what killed the app on a 106,227-row list.
// Persisted "this phone cannot run the model" flag (v1.2.7).
const RERANK_DISABLED_KEY = 'ai_rerank_auto_disabled';

/**
 * Best-effort free-RAM probe (MB). The managed Expo runtime exposes no
 * cross-platform free-memory API, so an absent API returns `null` — which the
 * guard treats as UNKNOWN (permissive) rather than pretending. When a device
 * memory module *is* linked, we use it; failures are swallowed.
 */
async function probeFreeMemMb(): Promise<number | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const rn = require('react-native') as { NativeModules?: Record<string, unknown> };
    const mod = rn?.NativeModules?.DeviceMemory as { getFreeMemory?: () => Promise<number> } | undefined;
    if (mod && typeof mod.getFreeMemory === 'function') {
      const bytes = await mod.getFreeMemory();
      if (typeof bytes === 'number' && bytes > 0) return Math.round(bytes / (1024 * 1024));
    }
  } catch { /* no memory API on this build */ }
  return null;
}

const PAGE = SEARCH_PAGE_SIZE;
const EMBEDDINGS_SETTING_KEY = 'search_embeddings';
// Feature 6: active search mode, resolved through the guarded adapter.
// Today's build has no bundled model/runtime, so this honestly reads as the
// offline semantic fallback; it flips automatically if/when a dev build
// bundles the int8 asset (see EMBEDDINGS.md).
const SEARCH_MODE_LABEL = searchModeLabel(resolveSearchMode(defaultEmbeddingEnv()));
const EXAMPLES = ['Swift ke brake pad', 'Creta ka aage wala shocker', 'front shock absorber', 'brek pad swift', 'innova clutch plate', '2018 Swift brake pad Bosch'];

function CatalogueScreenInner({ params }: { params?: { query?: string; focus?: boolean; source?: string; category?: string } }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  // v1.2.6: Part Catalog and Search are the SAME screen over the SAME offline
  // catalogue. `source` only decides which list session may be restored.
  const source = params?.source === 'Catalog' ? 'Catalog' : 'Catalogue';
  // Restore the list the user left when tapping a part (own-screen detail →
  // Back). A NEW search from elsewhere (params.query) always wins.
  const restoredRef = useRef<ReturnType<typeof readCatalogueSession<ScoredPart>>>(null);
  if (restoredRef.current === null) {
    const cand = readCatalogueSession<ScoredPart>();
    restoredRef.current = sessionUsable(cand, { source }) && !params?.query ? cand : null;
  }
  const restored = restoredRef.current;
  const [query, setQuery] = useState(params?.query ?? restored?.query ?? '');
  const [debounced, setDebounced] = useState(params?.query ?? restored?.query ?? '');
  // Shared filters live in the store so Inventory catalogue hits and the
  // scanner waterfall respect exactly the same Year/Type/Model/brands.
  const explicitFilters = store.catalogueFilters;
  const [dismissedParsed, setDismissedParsed] = useState<string[]>([]);
  // v1.2.7: a category tapped in the garage (or anywhere else) opens the paged
  // catalogue list already filtered to it — no typing, one tap.
  const categoryParamRef = useRef<string>(String(params?.category || ''));
  useEffect(() => {
    const cat = categoryParamRef.current;
    if (!cat) return;
    categoryParamRef.current = '';
    setQuery('');
    setDismissedParsed([...ALL_CATALOGUE_FILTER_KEYS]);
    store.setCatalogueFilters({ ...store.catalogueFilters, type: cat });
  }, [store]);
  // Bug 15: filters start collapsed so results are visible immediately.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [facets, setFacets] = useState<CatalogueFacets>({
    categories: [], types: [], brands: [], partBrands: [], makes: [], vehicleBrands: [], models: [], years: [], fuels: [], origins: [],
  });
  const [models, setModels] = useState<string[]>([]);
  // One bounded window of rows (never more than MAX_WINDOW_ROWS in memory).
  const [win, setWin] = useState<WindowState<ScoredPart>>(
    restored && restored.rows.length
      ? { rows: restored.rows as ScoredPart[], windowStart: restored.windowStart || 0, atEnd: !!restored.atEnd }
      : { rows: [], windowStart: 0, atEnd: false },
  );
  const results = win.rows;
  const [total, setTotal] = useState(restored ? restored.total || 0 : 0);
  const [totalIsPool, setTotalIsPool] = useState(restored ? !!restored.totalIsPool : false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  // Inline page-failure state: shown rows stay on screen, footer offers retry.
  const [pageError, setPageError] = useState('');
  const [embeddingsOn, setEmbeddingsOn] = useState(false);
  // Set once the first page has been merged, which unlocks the deferred
  // facets/chips/quality work (keeps list-open light on a 106k catalogue).
  const [firstPagePainted, setFirstPagePainted] = useState(false);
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
  // v1.2.7: why-matched notes from the search protocol (vehicle used as a
  // boost, type gate, empty-filter explanation). Never silent.
  const [searchNotes, setSearchNotes] = useState<string[]>([]);
  // v1.2.7 AI re-rank guard state (opt-in → memory/busy/cooldown → timeout →
  // auto-disable). Nothing here can throw into render.
  const [rerankState, setRerankState] = useState<RerankState>(() => initialRerankState(false));
  const rerankRef = useRef<RerankState>(initialRerankState(false));
  const commitRerank = useCallback((next: RerankState) => {
    rerankRef.current = next;
    setRerankState(next);
    if (next.autoDisabled) void setSetting(RERANK_DISABLED_KEY, '1').catch(() => undefined);
  }, []);
  // Bounded remote-thumbnail budget: only a handful of rows may mount a real
  // image at once (the rest show the cheap category badge).
  const imageBudgetRef = useRef(new ImageBudget(MAX_LIVE_IMAGES));
  // Query generation token: a superseded response is dropped, never appended.
  const genRef = useRef(0);
  // Guards duplicate/concurrent load-more (onEndReached can fire repeatedly).
  const loadingRef = useRef(false);
  // v1.2.8 end-of-list guard state: a momentum burst or a filter change during
  // the fling must never append a page from the previous list.
  const endReachedAtRef = useRef(0);
  const filtersVersionRef = useRef(0);
  const loadedFiltersVersionRef = useRef(0);
  const lastRecordedRef = useRef('');
  // Restored session → do NOT re-run page 1 (that is what jumped the user back
  // to the top of a fresh list). One skipped load only.
  const skipFirstLoadRef = useRef(!!restored);
  const restoreScrollRef = useRef<number>(restored ? restored.scrollOffset || 0 : 0);
  const scrollYRef = useRef<number>(restored ? restored.scrollOffset || 0 : 0);
  const listRef = useRef<FlatList<ScoredPart>>(null);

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

  // Debounce typing: ONE query per pause, never one per keystroke.
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query]);

  // AI re-rank opt-in (persisted, default OFF). While off, nothing loads the
  // embedding model — no asset download, no catalogue stamp scan, no ONNX
  // session, no vector maths — and search is plain SQL + Search v2 ranking.
  useEffect(() => {
    let alive = true;
    void getSetting(EMBEDDINGS_SETTING_KEY, '0').then((v) => {
      const on = v === '1';
      setEmbeddingsOptIn(on);
      if (alive) setEmbeddingsOn(on);
    }).catch(() => undefined);
    // Persisted auto-disable: a phone that failed the model twice never tries
    // again until the user re-enables it in Settings.
    void Promise.all([
      getSetting(EMBEDDINGS_SETTING_KEY, '0').catch(() => '0'),
      getSetting(RERANK_DISABLED_KEY, '0').catch(() => '0'),
    ]).then(([optIn, disabled]) => {
      const p = readPersisted(optIn, disabled);
      if (!alive) return;
      const base = initialRerankState(p.optedIn);
      const seeded: RerankState = p.autoDisabled
        ? { ...base, autoDisabled: true, status: 'disabled' }
        : base;
      rerankRef.current = seeded;
      setRerankState(seeded);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, []);
  const toggleEmbeddings = useCallback(() => {
    setEmbeddingsOn((prev) => {
      const next = !prev;
      setEmbeddingsOptIn(next);
      void setSetting(EMBEDDINGS_SETTING_KEY, next ? '1' : '0').catch(() => undefined);
      // Turning the feature back ON is an explicit retry: clear the persisted
      // auto-disable and the session failure count.
      const cleared = initialRerankState(next);
      rerankRef.current = cleared;
      setRerankState(cleared);
      void setSetting(RERANK_DISABLED_KEY, '0').catch(() => undefined);
      const vals = persistedValues({ optedIn: next, autoDisabled: false });
      void setSetting(EMBEDDINGS_SETTING_KEY, vals.optIn).catch(() => undefined);
      return next;
    });
  }, []);

  // Leaving Search releases the image budget and any native session.
  useEffect(() => () => {
    imageBudgetRef.current.reset();
    setEmbeddingsOptIn(false);
  }, []);

  // ── LIST-OPEN PATH (v1.2.5) ────────────────────────────────────────────────
  // Opening the catalogue used to kick off EVERY heavy catalogue query at once
  // (facets across 8 distinct-scan queries, a GROUP BY over all 106,227 rows for
  // the quality line, ~14 LIKE COUNTs over the whole table for quick chips, the
  // category roll-up) — on the same tick as the first page. On a phone that was
  // a multi-hundred-millisecond main-thread stall plus a large allocation right
  // when the screen appeared, and the screen could be killed before it painted.
  //
  // Now: (1) the shell paints immediately, (2) only cheap LOCAL reads run at
  // open, (3) the heavy derived data is deferred until after the first page has
  // been painted, runs sequentially, and every step is individually guarded so
  // one failure can never take the screen down.
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    void getRecentSearches().then((r) => { if (alive) setRecentSearches(r); }).catch(() => undefined);
    void getFavourites().then((f) => { if (alive) setFavourites(f); }).catch(() => undefined);
    void getRecentlyViewed().then((v) => { if (alive) setRecentlyViewed(v); }).catch(() => undefined);
    // (the old listItems({}) + getInventoryPriceMap() full-inventory preloads
    // are gone: stock/price badges come from the current page only.)
    return () => { alive = false; };
  }, [ready]);

  // Deferred, sequential, individually-guarded derived data (post first paint).
  useEffect(() => {
    if (!ready || !firstPagePainted) return;
    let alive = true;
    const timer = setTimeout(() => {
      void (async () => {
        const step = async (run: () => Promise<void>) => {
          if (!alive) return;
          try { await run(); } catch { /* one derived block failing never blocks the list */ }
        };
        await step(async () => { const f = await getCatalogueFacets(); if (alive) setFacets(f); });
        await step(async () => { const c = await getBrowseCategories({}); if (alive) setPopularCats(c.slice(0, 8)); });
        await step(async () => { const c = await getTopChips(8); if (alive) setTopChips(c); });
        await step(async () => { const q = await getCategoryQuality(); if (alive) setQuality(q); });
      })();
    }, 350);
    return () => { alive = false; clearTimeout(timer); };
  }, [ready, firstPagePainted]);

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

  /**
   * Resolve stock/price badges for the CURRENT PAGE only (≤30 parts → ≤90
   * codes). This replaces the old whole-inventory Map/Set preloads.
   */
  const annotateWithInventory = useCallback(async (items: ScoredPart[]): Promise<ScoredPart[]> => {
    const codes: string[] = [];
    for (const it of items) {
      for (const c of [it.part.oem, it.part.partNumber, it.part.barcode]) {
        const n = normalizeCode(c || '');
        if (n) codes.push(n);
      }
    }
    if (!codes.length) return items;
    const hits = await getInventoryMatchesForCodes(codes).catch(() => null);
    if (!hits || !hits.size) return items;
    for (const it of items) {
      const rowCodes = [it.part.oem, it.part.partNumber, it.part.barcode].map((c) => normalizeCode(c || '')).filter(Boolean);
      for (const c of rowCodes) {
        const hit = hits.get(c);
        if (hit) {
          it.inventoryPrice = hit.sellingPrice;
          it.inventoryQty = hit.qty;
          it.inventoryItemId = hit.itemId;
          if (!it.inStockLabel) it.inStockLabel = 'In stock';
          break;
        }
      }
    }
    return items;
  }, []);

  /**
   * Fetch ONE page (≤30 rows) and merge it into the bounded window.
   *   action 'new'     → replace everything (fresh query / filters / sort)
   *   action 'append'  → append while the window has room (cap 120)
   *   action 'replace' → window cap reached: drop the old window, start at
   *                      the next offset (memory stays flat while scrolling)
   * A newer query bumps the generation token, so a slow response from a
   * superseded query is dropped instead of being rendered.
   */
  const runSearch = useCallback(async (q: string, action: 'new' | 'append' | 'replace') => {
    const gen = nextGeneration(genRef.current);
    genRef.current = gen;
    loadingRef.current = true;
    // The page is being requested with the CURRENT query/filter version; the
    // end-of-list guard compares this to the live version before appending.
    if (action === 'new') { loadedFiltersVersionRef.current = filtersVersionRef.current; }
    setPageError('');
    if (action === 'new') setLoading(true); else setLoadingMore(true);
    let offset = 0;
    if (action !== 'new') {
      const plan = planLoadMore({
        shown: win.rows.length, total, windowStart: win.windowStart, loading: false, error: false, pageSize: PAGE,
      });
      if (plan.action === 'stop') {
        loadingRef.current = false;
        setLoading(false);
        setLoadingMore(false);
        return;
      }
      offset = plan.nextOffset;
    }
    try {
      // ── AI re-rank, guarded (v1.2.7) ───────────────────────────────────
      // Opt-in only, memory-checked, single-flight, timeout-bounded, and
      // scoped to the visible page (≤30 rows). Any failure folds into
      // persisted auto-disable instead of a crash-loop, and the screen shows
      // exactly “AI re-rank unavailable on this phone, normal search working”.
      let rerank: ((r: ScoredPart[]) => ScoredPart[]) | undefined;
      if (embeddingsOn && q.trim().length >= 2) {
        const freeMemMb = await probeFreeMemMb();
        const gate = canRerank({ state: rerankRef.current, freeMemMb, pageRows: 1 });
        if (gate.allowed) {
          commitRerank({ ...rerankRef.current, busy: true, generation: gen, status: 'loading' });
          const attempt = await withRerankTimeout(() => semanticRerankerFor(q));
          if (!attempt.ok) {
            commitRerank(applyRerankOutcome(rerankRef.current, { ok: false, failure: attempt.failure }));
          } else if (!attempt.value) {
            // The model layer declined (no runtime / no asset / opt-in race).
            commitRerank(applyRerankOutcome(rerankRef.current, { ok: false, failure: 'native_error' }));
          } else {
            const apply = attempt.value;
            commitRerank(applyRerankOutcome(rerankRef.current, { ok: true, failure: '' }));
            rerank = (rows) => {
              // Stale-query cancel: a superseded query never reorders a newer list.
              if (!isCurrentGeneration(gen, genRef.current)) return rows;
              try { return apply(clampRerankRows(rows)); } catch { return rows; }
            };
          }
        } else if (gate.reason === 'low_memory') {
          commitRerank(applyRerankOutcome(rerankRef.current, { ok: false, failure: 'low_memory' }));
        }
        // not_opted_in / auto_disabled / busy / cooldown / nothing_to_rank:
        // silently continue in plain SQL order (the banner explains any
        // persistent state).
      }
      if (isStaleResult(gen, genRef.current)) {
        if (rerankRef.current.busy) commitRerank(applyRerankOutcome(rerankRef.current, { ok: false, failure: 'stale' }));
        return;
      }
      const res = await searchCatalogueSemantic(q, {
        // No text → paginated SQL browse (real COUNT + LIMIT/OFFSET) of the
        // whole filtered catalogue, so the screen always shows real parts.
        browseAll: !q.trim(),
        limit: PAGE, offset,
        catalogueFilters: explicitFilters,
        dismissedParsedFilters: dismissedParsed,
        rerank,
      });
      if (isStaleResult(gen, genRef.current)) return;
      const items = await annotateWithInventory(res.items);
      if (isStaleResult(gen, genRef.current)) return;
      setModeLabel(embeddingStatusLabel());
      setSearchNotes(Array.isArray(res.notes) ? res.notes : []);
      setTotal(res.total);
      setTotalIsPool(res.totalIsCandidatePool === true);
      if (action === 'new') {
        setWin({ rows: dedupeById(items).slice(0, MAX_WINDOW_ROWS), windowStart: 0, atEnd: items.length === 0 });
        setFirstPagePainted(true);
      } else {
        setWin((prev) => applyPage(prev, items, action === 'replace' ? 'replace' : 'append', MAX_WINDOW_ROWS));
      }
    } catch (e) {
      if (!isStaleResult(gen, genRef.current)) {
        // Never crash the screen on a failed page: keep what is shown, log it
        // locally, and let the footer offer an inline retry.
        setPageError(e instanceof Error ? e.message : 'Search page failed');
        if (action === 'new') { setWin({ rows: [], windowStart: 0, atEnd: false }); setTotal(0); }
        void logLocalError('catalogue-search', e);
      }
    } finally {
      loadingRef.current = false;
      if (!isStaleResult(gen, genRef.current)) { setLoading(false); setLoadingMore(false); }
    }
  }, [annotateWithInventory, dismissedParsed, embeddingsOn, explicitFilters, total, win.rows.length, win.windowStart]);

  // New query / filters / catalogue readiness → fresh window from offset 0.
  useEffect(() => {
    if (!ready) return;
    // Any change here invalidates the in-flight/queued list: bump the version
    // so a momentum-scroll onEndReached from the previous query cannot append.
    filtersVersionRef.current += 1;
    // v1.2.6: coming back from a part detail restores the exact list the user
    // left — the restored rows stay, no re-query, no jump to the top.
    if (skipFirstLoadRef.current && !params?.query) { skipFirstLoadRef.current = false; return; }
    skipFirstLoadRef.current = false;
    void runSearch(debounced, 'new');
    // Optional online enhancement: opt-in only, never per keystroke, never
    // blocking the offline results (dormant until server vectors exist).
    if (embeddingsOn && debounced.trim()) {
      void searchCatalogueOnlineVector(debounced)
        .then((r) => setOnlineHits(r.length))
        .catch(() => undefined);
    }
  }, [debounced, ready, runSearch, embeddingsOn]);

  // Remember the list (query + filters + window + scroll) so tapping a part and
  // pressing Back returns to exactly this place. Bounded by the window cap.
  useEffect(() => {
    if (!ready || win.rows.length === 0) return;
    saveCatalogueSession<ScoredPart>({
      query: debounced,
      filters: explicitFilters,
      rows: win.rows,
      windowStart: win.windowStart,
      atEnd: win.atEnd,
      total,
      totalIsPool,
      scrollOffset: scrollYRef.current,
      source,
    });
  }, [ready, debounced, explicitFilters, win, total, totalIsPool, source]);

  // Load-more plan derived from the live window (single source of truth).
  const nextPlan = planLoadMore({
    shown: results.length, total, windowStart: win.windowStart,
    loading: loading || loadingMore, error: !!pageError, pageSize: PAGE,
  });
  const loadMore = useCallback(() => {
    if (!ready || loadingRef.current) return;
    const plan = planLoadMore({
      shown: win.rows.length, total, windowStart: win.windowStart,
      loading: loadingRef.current, error: !!pageError, pageSize: PAGE,
    });
    if (plan.action === 'stop') return;
    void runSearch(debounced, plan.action === 'replace' ? 'replace' : 'append');
  }, [debounced, pageError, ready, runSearch, total, win.rows.length, win.windowStart]);

  const sessionHint = restored
    ? `Back where you left off — ${win.rows.length} part${win.rows.length === 1 ? '' : 's'} still loaded. Type to search again.`
    : modeLabel;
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

      {/* v1.2.6: one BIG search box. Results arrive as you type (350 ms
          debounce, stale responses dropped, 30-row pages, virtualised list,
          budgeted images, embeddings off) — no “Search” button to press. */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Text style={{ fontSize: 20 }}>🔍</Text>
        <View style={{ flex: 1 }}>
          <NBInput
            value={query}
            // Safe autofocus: only when the caller asked for it (a tap on the
            // Home search bar), never on a cold start — so the keyboard can
            // never swallow the first tap or push layout around on launch.
            autoFocus={!!params?.focus}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            onChangeText={(t) => { setQuery(t); if (dismissedParsed.length) setDismissedParsed([]); }}
            placeholder="Search the offline catalogue — name, part no, OEM, car…"
            returnKeyType="search"
            style={{ minHeight: 56, fontSize: 16, borderRadius: 18 }}
          />
        </View>
        {query ? (
          <Pressable onPress={() => setQuery('')} hitSlop={10} accessibilityLabel="Clear search">
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 18, color: COLORS.muted }}>✕</Text>
          </Pressable>
        ) : null}
      </View>
      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
        {restored && !query.trim() ? sessionHint : modeLabel}
      </Text>

      {/* SEARCH-FIRST HOME (v1.2.1+): the search box + one-tap chips lead;
          category/vehicle browse is secondary, below. Everything here is a
          shortcut into the same gated Search v2 (+ MiniLM rerank) pipeline. */}
      {ready ? (
        <QuickChipsRow vehicle={vehicleSelection} onPick={(q) => setQuery(q)} topModels={topChips.models} topTypes={topChips.types} activeQuery={query.trim()} />
      ) : null}

      {ready ? (
        <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>
          {loading
            ? 'Searching…'
            : totalIsPool
              ? `${num(total)} top match${total === 1 ? '' : 'es'}`
              : `${num(total)} result${total === 1 ? '' : 's'}`}
          {hasFilters ? ` · ${resolvedFilters.chips.map((c) => `${c.label}: ${c.value}`).join(' · ')}` : ''}
        </Text>
      ) : null}

      {/* Why these results — the search protocol explains itself instead of
          dead-ending at 0 (vehicle used to rank, type gate, tapped filters). */}
      {ready && searchNotes.length ? (
        <View style={{ gap: 2 }}>
          {searchNotes.slice(0, 3).map((n) => (
            <Text key={`note-${n}`} style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
              ℹ️ {n}
            </Text>
          ))}
        </View>
      ) : null}

      {/* AI re-rank failed / auto-disabled: exact wording, no jargon, and the
          rest of search keeps working. */}
      {ready && rerankBanner(rerankState) ? (
        <Pressable onPress={() => { setEmbeddingsOn(false); setEmbeddingsOptIn(false); void setSetting(EMBEDDINGS_SETTING_KEY, '0').catch(() => undefined); }}>
          <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.black }}>
            {RERANK_UNAVAILABLE_TEXT}
          </Text>
        </Pressable>
      ) : null}

      {/* v1.2.5: AI re-rank is OPT-IN. Off by default — nothing large is
          downloaded or decoded, and search stays plain SQL + Search v2. */}
      {ready ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Chip
            label={embeddingsOn ? '✦ AI re-rank: ON' : 'AI re-rank: off'}
            small
            selected={embeddingsOn}
            onPress={toggleEmbeddings}
          />
          <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted, flexShrink: 1 }}>
            {embeddingsOn
              ? 'Re-orders only the current page (max 30). Slower on low-end phones.'
              : 'Keeps search light and instant. Turn on only if you want semantic ordering.'}
          </Text>
        </View>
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
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.8 }}>RECENT SEARCHES</Text>
              {/* v1.2.8: history is clearable (and clearing is honest — it wipes
                  the stored list, not just the chips on screen). */}
              <Pressable
                onPress={() => { void clearRecentSearches().then((empty) => setRecentSearches(empty)).catch(() => undefined); }}
                accessibilityLabel="Clear recent searches"
                hitSlop={8}
                style={{ paddingHorizontal: 8, paddingVertical: 2 }}
              >
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted }}>Clear</Text>
              </Pressable>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {recentChips(recentSearches).map((rq) => (
                <Chip key={`r-${rq}`} label={rq} small onPress={() => setQuery(rq)} />
              ))}
            </View>
          </View>
          {popularChips(recentSearches).length ? (
            <View style={{ gap: 5 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.8 }}>POPULAR</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {popularChips(recentSearches).map((pq) => (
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
              {/* v1.2.6: Origin (brand_type_guess) — only offered when the
                  catalogue actually contains recognised OEM/Aftermarket values. */}
              {facets.origins && facets.origins.length ? (
                <FilterRow label="ORIGIN" options={facets.origins} value={explicitFilters.origin || ''} onSelect={(v) => setExplicitFilter({ origin: v || undefined })} />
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

  // Skeleton shell: the list paints its frame immediately (v1.2.5) instead of
  // either a bare spinner or a stall while the first page resolves.
  const skeleton = ready && loading && results.length === 0 ? (
    <View style={{ paddingHorizontal: 16, gap: 10, marginTop: 10 }} accessibilityLabel="Loading catalogue parts">
      {[0, 1, 2, 3].map((i) => (
        <NBCard key={`sk-${i}`} style={{ gap: 8, opacity: 0.6 }}>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ width: 64, height: 64, borderRadius: 16, backgroundColor: COLORS.surface }} />
            <View style={{ flex: 1, gap: 7, justifyContent: 'center' }}>
              <View style={{ height: 12, borderRadius: 6, backgroundColor: COLORS.surface, width: '82%' }} />
              <View style={{ height: 10, borderRadius: 5, backgroundColor: COLORS.surface, width: '48%' }} />
              <View style={{ height: 10, borderRadius: 5, backgroundColor: COLORS.surface, width: '64%' }} />
            </View>
          </View>
        </NBCard>
      ))}
      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, textAlign: 'center' }}>
        Loading the first 30 parts…
      </Text>
    </View>
  ) : null;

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

  // v1.2.5: stable callbacks + a memoised row. Before, every page append
  // re-created the callbacks and re-rendered ALL previously rendered rows.
  const openPart = useCallback((part: CataloguePart) => {
    store.navigate('CatalogueDetail', { partId: part.id });
  }, [store]);
  const toggleFavouritePart = useCallback((part: CataloguePart) => {
    toggleFav({ id: part.id, name: part.name || part.partNumber || part.id });
  }, []);
  const budget = imageBudgetRef.current;
  // v1.2.8 (item G): long-press on a catalogue row copies its OEM number (or
  // the part number when there is no OEM) and says exactly what was copied.
  const copyRowCode = useCallback((part: CataloguePart) => {
    const target = primaryCopyTarget({ oem: part.oem, partNumber: part.partNumber, barcode: part.barcode });
    void copyAndDescribe(target).then((r) => store.toast(r.toast)).catch(() => undefined);
  }, []);
  const renderRow = useCallback(({ item }: { item: ScoredPart }) => (
    <CatalogueRow
      scored={item}
      favourite={favouriteIds.has(item.part.id)}
      onToggleFavourite={toggleFavouritePart}
      onOpen={openPart}
      imageBudget={budget}
      onCopyCode={copyRowCode}
    />
  ), [budget, copyRowCode, favouriteIds, openPart, toggleFavouritePart]);
  const keyOf = useCallback((it: ScoredPart) => it.part.id, []);

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.bg }}>
      <View style={{ paddingTop: insets.top + 4 }}>
        <ScreenHeader
          title="Find the right part"
          subtitle={ready ? `${num(catStatus.count)} parts · reference only · works offline` : 'Bundled reference library'}
          onBack={store.goBack}
          badge={<Sticker text={ready ? compactCount(catStatus.count) : '…'} variant="lime" />}
        />
      </View>
      <FlatList
        ref={listRef}
        keyboardShouldPersistTaps="handled"
        // v1.2.6: keep the scroll position in memory so Back from a part lands
        // where the user left, not at the top of the list.
        onScroll={(e) => { scrollYRef.current = e.nativeEvent.contentOffset.y; }}
        scrollEventThrottle={80}
        onContentSizeChange={() => {
          const y = restoreScrollRef.current;
          if (y > 0) {
            restoreScrollRef.current = 0;
            requestAnimationFrame(() => { try { listRef.current?.scrollToOffset({ offset: y, animated: false }); } catch { /* noop */ } });
          }
        }}
        data={results}
        // Stable identity (part id): no index suffix, so a page append can
        // never re-key — and therefore remount — rows that are already shown.
        keyExtractor={keyOf}
        renderItem={renderRow}
        ListHeaderComponent={header}
        ListEmptyComponent={loading && results.length === 0 ? (skeleton || undefined) : emptyState}
        contentContainerStyle={{ paddingTop: 4, paddingBottom: insets.bottom + 96, gap: 10 }}
        // Virtualisation: only a small band of rows is mounted at a time, and
        // off-screen rows are recycled instead of kept alive.
        initialNumToRender={6}
        maxToRenderPerBatch={6}
        windowSize={5}
        updateCellsBatchingPeriod={50}
        removeClippedSubviews
        extraData={favouriteIds}
        // Paging: one guarded request per end-of-list, never concurrent.
        onEndReached={(info?: { distanceFromEnd?: number }) => {
          // v1.2.8: one guard for every way this can misfire — a page already
          // loading, a momentum burst, a filter change mid-fling, or the list
          // already complete. No duplicate pages, no stale-list append.
          if (!shouldLoadMoreOnEndReached({
            loading: loadingMore || loadingRef.current,
            shown: results.length,
            total,
            filtersVersion: filtersVersionRef.current,
            loadedFiltersVersion: loadedFiltersVersionRef.current,
            lastFireAt: endReachedAtRef.current,
            distanceFromEnd: info && typeof info.distanceFromEnd === 'number' ? info.distanceFromEnd : undefined,
          })) return;
          endReachedAtRef.current = Date.now();
          if (nextPlan.action === 'append') loadMore();
        }}
        onEndReachedThreshold={END_REACHED_THRESHOLD}
        ListFooterComponent={<>
          {loadingMore ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 14 }}>
              <ActivityIndicator size="small" color={COLORS.black} />
              <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted }}>Loading more…</Text>
            </View>
          ) : null}
          {pageError ? (
            <View style={{ paddingHorizontal: 16, paddingVertical: 10, gap: 8 }}>
              <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.red }}>
                Couldn’t load the next page — the parts already shown are still here.
              </Text>
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{pageError}</Text>
              <NBButton title="↻ Retry this page" variant="lime" onPress={loadMore} />
            </View>
          ) : null}
          {nextPlan.action === 'replace' ? (
            <View style={{ paddingHorizontal: 16, paddingVertical: 10, gap: 8 }}>
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                Showing {num(results.length)} at a time (memory cap {MAX_WINDOW_ROWS}) — {num(total - (win.windowStart + results.length))} more match this search.
              </Text>
              <NBButton title={`Show next ${MAX_WINDOW_ROWS} parts →`} variant="white" onPress={loadMore} />
            </View>
          ) : null}
          {!loadingMore && !pageError && results.length > 0 && nextPlan.action === 'stop' ? (
            <Text style={{ textAlign: 'center', fontFamily: F.body, fontSize: 11, color: COLORS.muted, paddingVertical: 10 }}>
              {windowLabel({ shown: results.length, windowStart: win.windowStart, total })}
              {totalIsPool ? ' (top matches for this search)' : ''} · tap a part for details & Add to Inventory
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

/**
 * One catalogue row. Memoised (stable props only) so appending a page cannot
 * re-render rows that are already mounted, and the remote thumbnail is only
 * mounted when the row has been on screen for a moment AND the app-wide image
 * budget has a free slot (src/searchWindow.ts ImageBudget) — a 120-row list
 * must never start 120 decodes at once. The image is decoded to 64 px
 * (resizeMethod + fixed style), never at full resolution.
 */
const CatalogueRow = memo(function CatalogueRow({ scored, onOpen, favourite, onToggleFavourite, imageBudget, onCopyCode }: {
  scored: ScoredPart;
  onOpen: (part: CataloguePart) => void;
  favourite?: boolean;
  onToggleFavourite?: (part: CataloguePart) => void;
  imageBudget: ImageBudget;
  /** v1.2.8 (item G): long-press copies the OEM / part number + toast. */
  onCopyCode?: (part: CataloguePart) => void;
}) {
  const part: CataloguePart = scored.part;
  const [imgBad, setImgBad] = useState(false);
  const [imgAllowed, setImgAllowed] = useState(false);
  const imageUri = part.imageUrl && !isPlaceholderImageUrl(part.imageUrl) ? part.imageUrl : '';
  useEffect(() => {
    if (!imageUri || imgBad) { setImgAllowed(false); return; }
    // Defer slightly so a fast scroll does not queue work for rows the user
    // never stopped on, then claim a budget slot (released on unmount).
    const t = setTimeout(() => { setImgAllowed(imageBudget.request(part.id)); }, 120);
    return () => { clearTimeout(t); imageBudget.release(part.id); };
  }, [imageUri, imgBad, imageBudget, part.id]);
  // Bug 16: "Perfect fit" ONLY when both the model and the explicit part
  // type match (rankCatalogueParts sets this; reasons alone never qualify).
  const perfectFit = scored.perfectFit === true;
  // Null-safe: a row whose `reasons` did not survive (e.g. restored session from
  // an older shape, or a future producer) must render as a plain row — never
  // take the whole list down with “cannot read properties of undefined”.
  const reasons: string[] = Array.isArray(scored.reasons) ? scored.reasons : [];
  const fitLine = compatSummary(part, scored.matchedModel);
  const typeLabel = cataloguePartType(part);
  const shownImage = imageUri && imgAllowed ? imageUri : '';
  const codesLine = [part.oem ? `OEM ${part.oem}` : '', part.partNumber ? `#${part.partNumber}` : ''].filter(Boolean).join(' · ');
  // v1.2.6 card fields — every one from real data, hidden when absent.
  const origin = originBadge(part.origin);
  const gen = generationTitle(part);
  const cardDiscount = discountInfo(Number(part.price) || 0, Number(part.mrp) || 0);
  return (
    <Pressable
      onPress={() => onOpen(part)}
      onLongPress={() => { if (onCopyCode) onCopyCode(part); }}
      delayLongPress={400}
      style={{ paddingHorizontal: 16 }}
      accessibilityLabel={`Catalogue part ${part.name}`}
      accessibilityHint={
        primaryCopyTarget({ oem: part.oem, partNumber: part.partNumber, barcode: part.barcode })
          ? `Long-press to copy ${copyAccessibilityLabel(primaryCopyTarget({ oem: part.oem, partNumber: part.partNumber, barcode: part.barcode })).replace(/^Copy /, '')}`
          : undefined
      }
    >
      <NBCard style={{ gap: 10, padding: 12 }}>
        <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
          {shownImage ? (
            <Image
              source={{ uri: shownImage }}
              style={{ width: 64, height: 64, borderRadius: 16, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.borderSoft, flexShrink: 0 }}
              // v1.2.7: `contain`, never `cover` — a wide mounting or a tall
              // filter is shown whole instead of cropped to a square.
              resizeMode="contain"
              // Android: downsample during decode instead of decoding the
              // full-resolution catalogue photo into a 64 px slot.
              resizeMethod="resize"
              fadeDuration={0}
              onError={() => setImgBad(true)}
            />
          ) : (
            <View style={{ width: 64, height: 64, borderRadius: 16, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.borderSoft, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <CategoryBadge category={typeLabel || part.category || 'PART'} size={48} />
            </View>
          )}
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
              <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black, flex: 1 }} numberOfLines={2}>{rowTitle(part)}</Text>
              {onToggleFavourite ? (
                <Pressable
                  onPress={() => onToggleFavourite(part)}
                  hitSlop={10}
                  accessibilityLabel={favourite ? `Unpin ${part.name || 'part'} from favourites` : `Pin ${part.name || 'part'} to favourites`}
                  style={{ paddingHorizontal: 2 }}
                >
                  <Text style={{ fontSize: 18, color: favourite ? COLORS.black : COLORS.muted }}>{favourite ? '★' : '☆'}</Text>
                </Pressable>
              ) : null}
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {part.brand ? (
                <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }} numberOfLines={1}>{part.brand}</Text>
              ) : null}
              {/* OEM vs Aftermarket — only when the catalogue records it. */}
              {origin.show ? (
                <View style={{ backgroundColor: origin.kind === 'oem' ? COLORS.lime : COLORS.surface, borderRadius: 999, paddingHorizontal: 6, paddingVertical: 2 }}>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.black }}>{origin.kind === 'oem' ? 'OEM' : 'AFTERMARKET'}</Text>
                </View>
              ) : null}
              {part.position ? (
                <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }} numberOfLines={1}>{part.position}</Text>
              ) : null}
            </View>
            {codesLine ? (
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>{codesLine}</Text>
            ) : null}
            {gen ? (
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.purple }} numberOfLines={1}>{gen}</Text>
            ) : null}
          </View>
        </View>
        {(perfectFit || typeLabel || reasons[0] || scored.inStockLabel) ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {perfectFit ? (
              <View style={{ backgroundColor: COLORS.lime, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.black }}>✓ Perfect fit</Text>
              </View>
            ) : null}
            {reasons.slice(0, perfectFit ? 1 : 2).map((reason, ri) => (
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
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                    MRP <Text style={{ textDecorationLine: 'line-through' }}>{inr(part.mrp)}</Text>
                    {cardDiscount.has ? <Text style={{ fontFamily: F.bodyBlack, color: COLORS.black }}>{`  ${cardDiscount.pct}% off`}</Text> : null}
                  </Text>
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
            onPress={() => onOpen(part)}
            style={{ width: 44, height: 44, borderRadius: 22, paddingHorizontal: 0, flexShrink: 0 }}
            textStyle={{ fontSize: 20 }}
            accessibilityLabel={`Add ${part.name || 'part'} to inventory`}
          />
        </View>
      </NBCard>
    </Pressable>
  );
});

/**
 * Search screen = boundary + screen. Any throw inside Search (render, effect,
 * paging) shows a recoverable fallback with Retry / Clear search / Go back and
 * is logged locally, instead of force-closing the app (v1.2.5 crash fix).
 */
export function CatalogueScreen({ params }: { params?: { query?: string; focus?: boolean; source?: string; category?: string } }) {
  const store = useStore();
  return (
    <ErrorBoundary
      where="catalogue-search"
      title="Search hit a problem"
      help="Your catalogue and inventory are untouched. Clearing the search or turning AI re-rank off usually fixes it."
      actions={[
        {
          title: '✕ Clear search & filters',
          variant: 'black',
          onPress: () => {
            store.clearCatalogueFilters();
            store.navigate('Catalogue', { query: '' });
          },
        },
        { title: '← Go back', variant: 'outline', onPress: () => store.goBack() },
      ]}
    >
      <CatalogueScreenInner params={params} />
    </ErrorBoundary>
  );
}
