// Offline catalogue part detail — v1.2.6 rich (Boodmo-style) layout built ONLY
// from real catalogue fields.
//
// Open path stays light (v1.2.5 contract, unchanged):
//   * immediate: ONE part row + ≤20 fitment rows + a cheap capability probe
//   * deferred (150 ms after paint): compatibility page 1 (≤20 + COUNT),
//     strict replacements (≤30+30 candidates), related parts (≤12)
//   * on demand: “View more” compatibility pages (≤20 each), fit check (≤6 rows)
//
// Honesty rules (pure logic in src/catalogueDetail.ts, tested):
//   * origin badge only when the catalogue says OEM/Aftermarket
//   * discount only when price AND MRP are real
//   * replacements only for the same OEM or the same part type with shared
//     fitment — never a loose same-category row
//   * fit check answers fits / does-not-fit / not-enough-data from real rows
//   * every spec row comes from a real field; empty sections are not rendered
//     (this includes seller offers / price history, which this catalogue file
//     does not contain)

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Dimensions, Image, Linking, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, F, NBButton, NBCard, ScreenHeader, Sticker } from '../components';
import { CategoryBadge } from '../art';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { isSaved, getFavourites, toggleFavourite, recordViewed } from '../localLists';
import { inr, num, resolveSellingPrice } from '../format';
import {
  DETAIL_COMPAT_LIMIT, DETAIL_RELATED_LIMIT, DETAIL_REPLACEMENT_LIMIT,
  getCatalogueCapabilities, getCatalogueCompatibilityPage, getCatalogueCrossRefFitment,
  getCataloguePartDetail, getCataloguePartRelated, getCatalogueReplacements,
  getCatalogueSimilarWithFitment,
  type CatalogueDetail as CatalogueDetailData, type CatalogueReplacement, type CatalogueSimilar,
  type SimilarWithFitment,
} from '../catalogue';
import {
  COMPAT_PAGE_SIZE, compatYearBounds, detailSections, discountInfo, fitmentModels,
  galleryImages, generationTitle, originBadge, partTypeLabel, priceText, proseFor, specRows,
  type Capabilities,
} from '../catalogueDetail';
import { logLocalError } from '../errorLog';
import { ErrorBoundary } from '../ErrorBoundary';
import { SafeImage } from '../imageRuntime';
import { PhotoViewer } from './PhotoViewer';
import { getItemByCode } from '../db';
import { cataloguePartToDraft, compatSummary, isPlaceholderImageUrl, type CataloguePart, type CompatRow } from '../semantic';
import { copyAndDescribe, copyAccessibilityLabel, copyTargetsForPart, type CopyTarget } from '../copyCode';
import {
  CONFIDENCE_LABEL, evidenceSummary, groupEvidence, relatedVerdict, rowTitle, strictAlternates,
  type EvidenceGroups,
} from '../catalogueEvidence';
import { ZOOM_STEPS, containBox, nextZoom, viewerCaption } from '../imageZoom';
import {
  NOT_RECORDED_TEXT, SIMILAR_HAS_FITMENT_TEXT, SUITABLE_LABEL, buildSuitableFor,
  suitableForSourceLine, type SuitableFor,
} from '../suitableFor';
import { sanitizeFitmentText } from '../uiCopy';
import { buildStrictPriceCompare } from '../features';
import { fitmentEvidence, fitmentProvenanceLabel } from '../fitment';

const rowLine = (c: CompatRow): string =>
  [c.make, c.model].filter(Boolean).join(' ').trim() || 'Vehicle';

const yearLine = (c: CompatRow): string => {
  const b = compatYearBounds(c);
  if (b.from && b.to && b.from !== b.to) return `${b.from}–${b.to}`;
  if (b.from) return `${b.from}`;
  return c.year ? String(c.year) : '';
};

function SpecRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: 'row', gap: 10, paddingVertical: 4 }}>
      <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted, width: 124, flexShrink: 0 }}>{label}</Text>
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black, flex: 1, flexShrink: 1 }}>
        {value.replace(/([|;])/g, '$1 ')}
      </Text>
    </View>
  );
}

function ChipRow({ label, variant }: { label: string; variant?: 'black' | 'lime' | 'purple' | 'red' }) {
  return <Sticker text={label} variant={variant || 'black'} />;
}

function CatalogueDetailInner({ params }: { params: { partId?: string } }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const partId = (params.partId || '').trim();

  const [data, setData] = useState<CatalogueDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [imgBad, setImgBad] = useState(false);
  // v1.2.7 fullscreen photo viewer: zoom steps only (no gesture deps).
  const [viewerOpen, setViewerOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [imgReady, setImgReady] = useState(false);
  const [imgIndex, setImgIndex] = useState(0);
  const [invPrice, setInvPrice] = useState<number | undefined>(undefined);
  const [favourite, setFavourite] = useState(false);

  // Deferred sections.
  const [related, setRelated] = useState<CatalogueSimilar[]>([]);
  const [relatedLoading, setRelatedLoading] = useState(false);
  const [replacements, setReplacements] = useState<CatalogueReplacement[]>([]);
  const [replacementsLoading, setReplacementsLoading] = useState(false);

  // Compatibility (paged).
  const [compatRows, setCompatRows] = useState<CompatRow[]>([]);
  const [compatTotal, setCompatTotal] = useState(0);
  const [compatHasMore, setCompatHasMore] = useState(false);
  const [compatLoading, setCompatLoading] = useState(false);
  const [compatAll, setCompatAll] = useState(false);

  // v1.3.0: automatic compatibility (no Make picker). Sources, all bounded.
  const [suitable, setSuitable] = useState<SuitableFor | null>(null);
  const [crossRefVia, setCrossRefVia] = useState<string>('');
  const [similarFit, setSimilarFit] = useState<SimilarWithFitment[]>([]);

  const [attempt, setAttempt] = useState(0);
  const genRef = useRef(0);

  /**
   * DETAIL-OPEN PATH. Every step is generation-guarded: a late response for a
   * part the user already left can never paint over the current one.
   */
  useEffect(() => {
    const gen = genRef.current + 1;
    genRef.current = gen;
    setData(null);
    setRelated([]);
    setReplacements([]);
    setCompatRows([]);
    setCompatTotal(0);
    setCompatHasMore(false);
    setCompatAll(false);
    setSuitable(null);
    setCrossRefVia('');
    setSimilarFit([]);
    setLoading(true);
    setLoadError('');
    setImgBad(false);
    setImgReady(false);
    setImgIndex(0);
    setInvPrice(undefined);
    if (!partId) { setLoading(false); return; }

    let timer: ReturnType<typeof setTimeout> | null = null;
    void (async () => {
      try {
        const d = await getCataloguePartDetail(partId);
        if (genRef.current !== gen) return;
        setData(d);
        setLoading(false);
        const p = d && d.part ? d.part : null;
        if (!p) return;

        // Cheap capability probe: decides whether the schema-ready sections
        // (offers / price history) may be drawn at all.
        void getCatalogueCapabilities().then((c) => { if (genRef.current === gen) setCaps(c); }).catch(() => undefined);

        // Deferred heavy-ish work, strictly AFTER the detail has painted.
        timer = setTimeout(() => {
          if (genRef.current !== gen) return;
          setRelatedLoading(true);
          void getCataloguePartRelated(partId, DETAIL_RELATED_LIMIT)
            .then((list) => { if (genRef.current === gen) setRelated(Array.isArray(list) ? list : []); })
            .catch(() => { if (genRef.current === gen) setRelated([]); })
            .finally(() => { if (genRef.current === gen) setRelatedLoading(false); });
          setReplacementsLoading(true);
          void getCatalogueReplacements(partId, DETAIL_REPLACEMENT_LIMIT)
            .then((list) => { if (genRef.current === gen) setReplacements(Array.isArray(list) ? list : []); })
            .catch(() => { if (genRef.current === gen) setReplacements([]); })
            .finally(() => { if (genRef.current === gen) setReplacementsLoading(false); });
          setCompatLoading(true);
          void getCatalogueCompatibilityPage(partId, 0, COMPAT_PAGE_SIZE)
            .then((page) => {
              if (genRef.current !== gen) return;
              setCompatRows(Array.isArray(page.rows) ? page.rows : []);
              setCompatTotal(Number(page.total) || 0);
              setCompatHasMore(!!page.hasMore);
            })
            .catch(() => { if (genRef.current === gen) setCompatRows([]); })
            .finally(() => { if (genRef.current === gen) setCompatLoading(false); });

          // v1.3.0 AUTOMATIC COMPATIBILITY. Never asks the shop for a make.
          // Two extra bounded reads (8 parts / 60 rows for the OEM cross-ref,
          // ≤4 similar parts with fitment) — everything caps out, so this can
          // never grow with the size of the catalogue.
          void getCatalogueCompatibilityPage(partId, 0, COMPAT_PAGE_SIZE)
            .then((page) => {
              if (genRef.current !== gen) return;
              const rows = Array.isArray(page.rows) ? page.rows : [];
              setSuitable(buildSuitableFor({ part: p, compatRows: rows }));
            })
            .catch(() => { if (genRef.current === gen) setSuitable(buildSuitableFor({ part: p, compatRows: [] })); });

          void getCatalogueCrossRefFitment(partId)
            .then((ref) => {
              if (genRef.current !== gen) return;
              setCrossRefVia(ref && ref.codes && ref.codes.length ? ref.codes[0] : '');
              setSuitable((prev) => {
                // Rebuild with the cross-reference rows folded in (the later
                // call wins only for the fields it adds — page rows are kept).
                const base = prev && !prev.empty ? prev : null;
                const merged = buildSuitableFor({
                  part: p,
                  compatRows: base ? undefined : [],
                  crossRefRows: ref && Array.isArray(ref.rows) ? ref.rows : [],
                });
                if (base && base.makes.length) {
                  const again = buildSuitableFor({
                    part: p,
                    compatRows: (Array.isArray(p.compat) ? p.compat : []),
                    crossRefRows: ref && Array.isArray(ref.rows) ? ref.rows : [],
                  });
                  return again;
                }
                return merged;
              });
            })
            .catch(() => undefined);
        }, 150);

        // Bug 4: when this part is stocked, the inventory selling price is THE
        // price (same source Billing / Part Detail charge).
        const it = await getItemByCode(p.partNumber || p.oem || p.barcode || '').catch(() => null);
        if (genRef.current === gen && it) setInvPrice(it.sellingPrice);
        if (genRef.current === gen) {
          void recordViewed({ id: p.id, name: p.name || p.partNumber || p.id }).catch(() => undefined);
        }
        const favs = await getFavourites().catch(() => []);
        if (genRef.current === gen) setFavourite(isSaved(favs, p.id));
      } catch (e) {
        if (genRef.current !== gen) return;
        setData(null);
        setLoading(false);
        setLoadError(e instanceof Error ? e.message : 'Could not open this catalogue part');
        void logLocalError('catalogue-detail', e);
      }
    })();

    return () => {
      if (timer) clearTimeout(timer);
      if (genRef.current === gen) genRef.current = gen + 1;
    };
  }, [partId, attempt]);

  const retry = useCallback(() => setAttempt((a) => a + 1), []);

  // ── safe values (every catalogue field is nullable at these fill rates) ───
  const part: CataloguePart | null = data && data.part ? data.part : null;
  const safeName = (part && typeof part.name === 'string' && part.name.trim()) || 'Unnamed part';
  const safePrice = part && Number.isFinite(Number(part.price)) ? Number(part.price) : 0;
  const safeMrp = part && Number.isFinite(Number(part.mrp)) ? Number(part.mrp) : 0;
  const safeFitModels = part && Array.isArray(part.fitModels) ? part.fitModels.filter(Boolean) : [];
  const safeCategory = (part && typeof part.category === 'string' && part.category) || '';
  const safeBrand = (part && typeof part.brand === 'string' && part.brand) || '';
  const safeOem = (part && typeof part.oem === 'string' && part.oem) || '';
  const safePartNumber = (part && typeof part.partNumber === 'string' && part.partNumber) || '';
  // Copy targets derived from the REAL part values (empty ones never offered).
  const codeTargets: CopyTarget[] = part ? copyTargetsForPart(part) : [];
  const safeBarcode = (part && typeof part.barcode === 'string' && part.barcode) || '';
  const rawSimilar = Array.isArray(related) ? related.filter((r) => r && r.part) : [];
  const rawReplacements = Array.isArray(replacements) ? replacements.filter((r) => r && r.part) : [];
  const safeCompatRows = Array.isArray(compatRows) ? compatRows.filter(Boolean) : [];

  const images = useMemo(() => galleryImages(part || {}), [part]);
  // ── MERGED COMPATIBILITY EVIDENCE (v1.2.7) ────────────────────────────────
  // compat rows + parsed fitment text + title mentions, each labelled. A part
  // whose fitment text says “Ford EcoSport” is never reported as having no
  // fitment just because the compat table is sparse.
  const evidence: EvidenceGroups = useMemo(
    () => groupEvidence(part || {}, null),
    [part],
  );
  const evidenceLine = useMemo(() => evidenceSummary(evidence), [evidence]);
  // Cleaned fitment/description text (junk-free) — '' means "show nothing".
  const cleanFitmentText = useMemo(
    () => sanitizeFitmentText([(part && part.fitmentText) || '', (part && part.description) || ''].filter(Boolean).join(' · ')),
    [part],
  );

  // ── STRICT ALTERNATES / RELATED (v1.2.7) ─────────────────────────────────
  // No random same-category rows: an alternate needs the same OEM/part number,
  // or the same standard part type AND a shared vehicle. Related rows must pass
  // the same test or carry a clean same-type name; junk ('.Box Assy', '.Cap ₹8',
  // mascots, code-only titles) is dropped entirely. When nothing survives the
  // sections say “no verified alternate” instead of showing noise.
  const strictReplacementList = useMemo(
    () => strictAlternates(part || {}, rawReplacements, null, DETAIL_REPLACEMENT_LIMIT),
    [part, rawReplacements],
  );
  const safeReplacements = useMemo(
    () => strictReplacementList.map((x) => x.item),
    [strictReplacementList],
  );
  const safeSimilar = useMemo(
    () => rawSimilar.filter((r) => relatedVerdict(part || {}, { ...r.part, id: r.part.id }).ok),
    [part, rawSimilar],
  );
  const heroUrl = images[imgIndex] || '';
  const canShowImage = !!heroUrl && !imgBad && !isPlaceholderImageUrl(heroUrl);

  useEffect(() => {
    if (!canShowImage) { setImgReady(false); return; }
    // Lazy hero: one deferred decode, downsampled, never a decode storm on open.
    const t = setTimeout(() => setImgReady(true), 150);
    return () => clearTimeout(t);
  }, [canShowImage, heroUrl]);

  const shownImage = canShowImage && imgReady ? heroUrl : '';
  const sellPrice = resolveSellingPrice(safePrice, invPrice);
  const disc = discountInfo(sellPrice, safeMrp);
  const origin = originBadge(part ? part.origin : '');
  const genTitle = generationTitle(part || {});
  const typeLabel = partTypeLabel(part || {});
  const specList = specRows(part || {});
  const prose = proseFor(part || {});
  const fitModelChips = fitmentModels(part || {}, 16);
  const otherPrice = part && Number.isFinite(Number(part.otherPrice)) ? Number(part.otherPrice) : 0;
  const otherUrl = (part && typeof part.otherSourceUrl === 'string' && part.otherSourceUrl) || '';
  const sourceUrl = (part && typeof part.source === 'string' && /^https?:\/\//i.test(part.source)) ? part.source : '';

  const sections = detailSections(part || {}, caps, {
    replacements: safeReplacements.length,
    related: safeSimilar.length,
    compatRows: safeCompatRows.length,
  });

  const fitmentLabel = fitmentProvenanceLabel(fitmentEvidence({
    fitModels: safeFitModels,
    fitmentText: part && part.fitmentText ? part.fitmentText : '',
    name: safeName === 'Unnamed part' ? '' : safeName,
    description: part && part.description ? part.description : '',
    compat: safeCompatRows as any,
  }).level);

  // ── compatibility paging ─────────────────────────────────────────────────
  const loadMoreCompat = useCallback(() => {
    if (!partId || compatLoading) return;
    const gen = genRef.current;
    setCompatLoading(true);
    void getCatalogueCompatibilityPage(partId, compatRows.length, COMPAT_PAGE_SIZE)
      .then((page) => {
        if (genRef.current !== gen) return;
        const next = Array.isArray(page.rows) ? page.rows : [];
        setCompatRows((prev) => {
          const seen = new Set(prev.map((r) => `${r.make}|${r.model}|${r.year}|${r.yearFrom}|${r.yearTo}`));
          return [...prev, ...next.filter((r) => !seen.has(`${r.make}|${r.model}|${r.year}|${r.yearFrom}|${r.yearTo}`))];
        });
        setCompatTotal(Number(page.total) || 0);
        setCompatHasMore(!!page.hasMore);
      })
      .catch(() => undefined)
      .finally(() => { if (genRef.current === gen) setCompatLoading(false); });
  }, [partId, compatRows.length, compatLoading]);

  // v1.3.0: only when NOTHING is recorded do we look for similar parts that do
  // have known fitment (bounded: ≤4 parts, each with ≤3 makes × ≤3 models).
  useEffect(() => {
    if (!partId || !suitable || !suitable.empty) { setSimilarFit([]); return; }
    const gen = genRef.current;
    void getCatalogueSimilarWithFitment(partId, 4)
      .then((list) => { if (genRef.current === gen) setSimilarFit(Array.isArray(list) ? list : []); })
      .catch(() => { if (genRef.current === gen) setSimilarFit([]); });
  }, [partId, suitable]);

  const openLink = useCallback((url: string) => {
    if (!/^https?:\/\//i.test(url)) return;
    void Linking.openURL(url).catch(() => store.toast('Could not open that link'));
  }, [store]);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 96 }}>
      <ScreenHeader
        title="Catalogue Part"
        subtitle="Offline catalogue · not your stock"
        onBack={store.goBack}
        badge={<Sticker text="CATALOGUE" variant="purple" />}
      />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        {loading ? (
          <View style={{ gap: 12 }} accessibilityLabel="Loading catalogue part">
            <View style={{ height: 220, borderRadius: 24, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.borderSoft }} />
            <NBCard style={{ gap: 8 }}>
              <View style={{ height: 18, width: '70%', borderRadius: 9, backgroundColor: COLORS.surface }} />
              <View style={{ height: 14, width: '40%', borderRadius: 7, backgroundColor: COLORS.surface }} />
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 }}>
                <ActivityIndicator size="small" color={COLORS.purple} />
                <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted }}>Opening catalogue part…</Text>
              </View>
            </NBCard>
          </View>
        ) : loadError ? (
          <NBCard style={{ gap: 8 }}>
            <Sticker text="COULD NOT OPEN PART" variant="red" />
            <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>This catalogue part could not be opened</Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>{loadError}</Text>
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
              Your inventory, bills and settings are untouched. The detail is saved on this phone so it can be fixed.
            </Text>
            <NBButton title="↻ Try again" variant="lime" onPress={retry} />
            <NBButton title="← Back to catalogue" variant="white" onPress={() => store.goBack()} />
          </NBCard>
        ) : !part ? (
          <NBCard style={{ gap: 8 }}>
            <Sticker text={partId ? 'PART NOT FOUND' : 'NO PART SELECTED'} variant="purple" />
            <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>
              {partId ? 'This part is not in the offline catalogue' : 'No part was selected'}
            </Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
              {partId
                ? 'It may have been removed, or the catalogue is still preparing. Your inventory is unaffected — nothing was changed or deleted.'
                : 'Open a part from Search or the vehicle browse list to see its details here.'}
            </Text>
            <NBButton title="← Back to catalogue" variant="white" onPress={() => store.goBack()} />
          </NBCard>
        ) : (
          <>
            {/* ── 1. Gallery ─────────────────────────────────────────────── */}
            <View style={{
              borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 24, backgroundColor: COLORS.white,
              alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
              shadowColor: COLORS.black, shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.10, shadowRadius: 8, elevation: 2,
            }}>
              {shownImage ? (
                <Pressable onPress={() => { setZoom(1); setViewerOpen(true); }} accessibilityLabel="Open the photo full screen">
                  {/* v1.3.1: SafeImage normalises the URL (trim, //host → https,
                      http → https, %20, data:/file:, junk rejection), retries twice
                      with backoff, and shows an honest placeholder instead of a
                      broken box. The viewer opens for ONE photo as well as many. */}
                  <SafeImage
                    url={shownImage}
                    style={{ width: '100%', height: 260 }}
                    resizeMode="contain"
                    accessibilityLabel={safeName || 'Part photo'}
                    placeholderText={safeName ? undefined : 'No photo'}
                  />
                  <View style={{ position: 'absolute', right: 10, bottom: 10, backgroundColor: COLORS.white, borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 4 }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.black }}>⤢ TAP TO ZOOM</Text>
                  </View>
                </Pressable>
              ) : (
                <View style={{ alignItems: 'center', gap: 6, padding: 28 }}>
                  <CategoryBadge category={typeLabel || safeCategory || 'PART'} size={120} />
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>NO PHOTO IN CATALOGUE</Text>
                  <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted, textAlign: 'center' }}>
                    {images.length === 0 ? 'This part has no photo in the offline catalogue' : 'Photo could not be loaded'}
                  </Text>
                </View>
              )}
            </View>
            {images.length > 1 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                {images.map((u, i) => (
                  <Pressable key={`${u}-${i}`} onPress={() => { setImgIndex(i); setImgBad(false); }} accessibilityLabel={`Photo ${i + 1}`}>
                    <View style={{ borderWidth: 2, borderColor: i === imgIndex ? COLORS.black : COLORS.borderSoft, borderRadius: 14, overflow: 'hidden' }}>
                      <SafeImage url={u} inList style={{ width: 62, height: 62 }} resizeMode="contain" placeholder={false} />
                    </View>
                  </Pressable>
                ))}
              </ScrollView>
            ) : null}
            {/* ── FULLSCREEN PHOTO VIEWER (v1.3.1) ─────────────────────────
                Replaced the tap-to-step modal with a real viewer: pinch (2 fingers),
                drag-to-pan when zoomed, double-tap 1× ⇄ 2.5×, swipe left/right on a
                multi-photo gallery, a ✕/Reset that is always reachable, and — the
                regression that made "zoom not working" — it opens for a part with a
                SINGLE photo too (the old block only rendered when there were two or
                more photos). Gestures use PanResponder, which ships with React
                Native: no new native dependency. */}
            <PhotoViewer
              visible={viewerOpen && images.length > 0}
              urls={images}
              index={imgIndex}
              title={safeName || undefined}
              onClose={() => { setViewerOpen(false); setZoom(1); }}
              onIndexChange={(i) => { setImgIndex(i); setImgBad(false); }}
            />

            {/* ── 2. Identity: badges, title, codes, fitment ─────────────── */}
            <View style={{ gap: 8 }}>
              <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <Pressable
                  onPress={() => { void toggleFavourite({ id: part.id, name: safeName === 'Unnamed part' ? (safePartNumber || part.id) : safeName }).then((list) => setFavourite(isSaved(list, part.id))).catch(() => undefined); }}
                  hitSlop={10}
                  accessibilityLabel={favourite ? 'Remove from wishlist' : 'Save to wishlist'}
                  style={{ borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5, backgroundColor: COLORS.white }}
                >
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>{favourite ? '★ Saved' : '☆ Save'}</Text>
                </Pressable>
                {/* Origin badge — only from real brand_type/origin data. */}
                {sections.origin ? (
                  <ChipRow label={origin.label} variant={origin.kind === 'oem' ? 'lime' : 'purple'} />
                ) : (
                  <ChipRow label="ORIGIN NOT IN CATALOGUE" variant="black" />
                )}
                {safeBrand ? <ChipRow label={safeBrand.toUpperCase().slice(0, 22)} variant="black" /> : null}
                {typeLabel ? <ChipRow label={typeLabel.toUpperCase().slice(0, 22)} variant="lime" /> : null}
              </View>

              <Text style={{ fontFamily: F.black, fontSize: 23, color: COLORS.black }}>{safeName}</Text>
              {part.hindiAlias ? (
                <Text style={{ fontFamily: F.bodyBold, fontSize: 14, color: COLORS.muted }}>{part.hindiAlias}</Text>
              ) : null}
              {genTitle ? (
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple, letterSpacing: 0.4 }}>{genTitle}</Text>
              ) : null}

              <View style={{ flexDirection: 'row', gap: 14, flexWrap: 'wrap' }}>
                {/* v1.2.8 (item G): the OEM / part number is one tap to the
                    clipboard, with a toast naming the value that was copied. */}
                {safePartNumber ? (
                  <Pressable
                    onPress={() => {
                      const t = codeTargets.find((x) => x.kind === 'partNumber') || null;
                      void copyAndDescribe(t).then((r) => store.toast(r.toast)).catch(() => undefined);
                    }}
                    accessibilityLabel={copyAccessibilityLabel(codeTargets.find((x) => x.kind === 'partNumber') || null)}
                    style={{ minHeight: 32, justifyContent: 'center' }}
                  >
                    <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>
                      Part no <Text style={{ fontFamily: F.bodyBlack }}>{safePartNumber}</Text>
                      {part.partNumberType ? <Text style={{ fontFamily: F.body, color: COLORS.muted }}> · {part.partNumberType}</Text> : null}
                      <Text style={{ fontFamily: F.body, color: COLORS.muted }}>  ⧉</Text>
                    </Text>
                  </Pressable>
                ) : null}
                {safeOem ? (
                  <Pressable
                    onPress={() => {
                      const t = codeTargets.find((x) => x.kind === 'oem') || null;
                      void copyAndDescribe(t).then((r) => store.toast(r.toast)).catch(() => undefined);
                    }}
                    accessibilityLabel={copyAccessibilityLabel(codeTargets.find((x) => x.kind === 'oem') || null)}
                    style={{ minHeight: 32, justifyContent: 'center' }}
                  >
                    <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>
                      OEM <Text style={{ fontFamily: F.bodyBlack }}>{safeOem}</Text>
                      <Text style={{ fontFamily: F.body, color: COLORS.muted }}>  ⧉</Text>
                    </Text>
                  </Pressable>
                ) : null}
                {part.position ? (
                  <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>{part.position}</Text>
                ) : null}
              </View>

              {fitModelChips.length && !safeCompatRows.length ? (
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>Fits {fitModelChips.slice(0, 8).join(' · ')}</Text>
              ) : null}
              {safeCategory ? (
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                  {[safeCategory, part.subcategory, part.sourceCategoryRaw].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(' › ')}
                </Text>
              ) : null}
            </View>

            {/* ── 3. Price + MRP + discount + alternates ─────────────────── */}
            <NBCard style={{ gap: 8 }}>
              {sellPrice > 0 ? (
                <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
                  <Text style={{ fontFamily: F.black, fontSize: 30, color: COLORS.black }}>{inr(sellPrice)}</Text>
                  {disc.has ? (
                    <>
                      <Text style={{ fontFamily: F.bodyBold, fontSize: 15, color: COLORS.muted, textDecorationLine: 'line-through', paddingBottom: 4 }}>MRP {inr(safeMrp)}</Text>
                      <Sticker text={`${disc.pct}% OFF`} variant="lime" />
                    </>
                  ) : safeMrp > 0 && safeMrp <= sellPrice ? (
                    <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, paddingBottom: 5 }}>MRP {inr(safeMrp)}</Text>
                  ) : (
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, paddingBottom: 6 }}>MRP not in catalogue</Text>
                  )}
                </View>
              ) : (
                <Text style={{ fontFamily: F.bodyBold, fontSize: 15, color: COLORS.muted }}>{priceText(safePrice)} — set it when adding</Text>
              )}
              <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                <Sticker text={invPrice !== undefined ? 'YOUR PRICE' : 'CATALOGUE PRICE'} variant="black" />
                {safeMrp > 0 ? <Sticker text={`MRP ${inr(safeMrp)}`} variant="purple" /> : null}
                {part.unit ? <Sticker text={`PER ${String(part.unit).toUpperCase().slice(0, 10)}`} variant="black" /> : null}
              </View>
              {/* Alternate source price: a different listing's real price. */}
              {otherPrice > 0 || otherUrl ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderTopWidth: 1.5, borderTopColor: COLORS.borderSoft, paddingTop: 8 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>
                      Another source lists this at {otherPrice > 0 ? inr(otherPrice) : 'a price not recorded'}
                    </Text>
                    <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>From the catalogue’s second source — check it before quoting.</Text>
                  </View>
                  {otherUrl ? <NBButton title="Open ↗" variant="white" small onPress={() => openLink(otherUrl)} /> : null}
                </View>
              ) : null}
            </NBCard>

            {/* ── 4. Actions ─────────────────────────────────────────────── */}
            <NBButton
              title="＋ Add to Inventory →"
              variant="lime"
              onPress={() => store.navigate('AddPart', {
                lookupDraft: cataloguePartToDraft(part, undefined, store.catalogueFilters.model || undefined),
                lookupCode: safeOem || safePartNumber || safeBarcode || part.id,
              })}
              style={{ minHeight: 54 }}
            />
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <NBButton
                title="🧾 Add to Billing"
                variant="black"
                onPress={() => store.navigate('Billing', { prefillCode: safePartNumber || safeOem || safeBarcode || '' })}
                style={{ flex: 1 }}
              />
              <NBButton
                title={favourite ? '★ Saved' : '☆ Wishlist'}
                variant="white"
                onPress={() => { void toggleFavourite({ id: part.id, name: safeName === 'Unnamed part' ? (safePartNumber || part.id) : safeName }).then((list) => setFavourite(isSaved(list, part.id))).catch(() => undefined); }}
                style={{ flex: 1 }}
              />
            </View>
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, textAlign: 'center' }}>
              Catalogue parts are reference only — nothing is added to your stock until you confirm it in the form.
            </Text>

            {/* ── SUITABLE FOR (v1.3.0 — fully automatic) ──────────────── */}
            {/* No Make/Model picker: the answer is derived from the catalogue
                itself (DB rows → fitment text → title → same-OEM cross-ref) and
                grouped Make ▸ Model ▸ years with a confidence on every group. */}
            <ErrorBoundary
              where="catalogue-detail-suitable"
              title="Compatibility could not be shown"
              help="The rest of the part is fine — open the part again to retry."
            >
              <NBCard style={{ gap: 8 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>SUITABLE FOR</Text>
                {!suitable && loading ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <ActivityIndicator size="small" color={COLORS.purple} />
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>Checking fitment…</Text>
                  </View>
                ) : suitable && !suitable.empty ? (
                  <>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <Sticker
                        text={SUITABLE_LABEL[suitable.confidence].toUpperCase()}
                        variant={suitable.confidence === 'confirmed' ? 'lime' : 'purple'}
                      />
                      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, flexShrink: 1, minWidth: 0 }}>
                        {num(suitable.total)} cars
                      </Text>
                    </View>
                    {suitable.makes.map((mk) => (
                      <View key={`sf-${mk.make}`} style={{ gap: 3, borderTopWidth: 1.5, borderTopColor: COLORS.borderSoft, paddingTop: 6 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <Text style={{ fontFamily: F.black, fontSize: 14, color: COLORS.black, flex: 1, flexShrink: 1, minWidth: 0 }} numberOfLines={1}>
                            {mk.make}
                          </Text>
                          <Sticker
                            text={SUITABLE_LABEL[mk.confidence].toUpperCase()}
                            variant={mk.confidence === 'confirmed' ? 'lime' : 'purple'}
                          />
                        </View>
                        {mk.models.map((mo) => (
                          <View key={`sf-${mk.make}-${mo.model}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black, flex: 1, flexShrink: 1, minWidth: 0 }} numberOfLines={1}>
                              {mo.model}
                            </Text>
                            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, flexShrink: 0 }} numberOfLines={1}>
                              {mo.years || 'years not stated'}
                            </Text>
                          </View>
                        ))}
                        {mk.models.length < (suitable.hiddenModels || 0) ? null : null}
                      </View>
                    ))}
                    {suitable.hiddenModels > 0 ? (
                      <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>
                        +{num(suitable.hiddenModels)} more models in this catalogue
                      </Text>
                    ) : null}
                    <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>
                      From {suitableForSourceLine(suitable) || 'the catalogue'}
                      {crossRefVia ? ` · same code ${crossRefVia}` : ''}
                    </Text>
                    {suitable.confidence !== 'confirmed' ? (
                      <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>
                        Check the box or the old part before fitting.
                      </Text>
                    ) : null}
                  </>
                ) : (
                  <>
                    <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>{NOT_RECORDED_TEXT}</Text>
                    {similarFit.length ? (
                      <>
                        <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted, marginTop: 2 }}>{SIMILAR_HAS_FITMENT_TEXT}</Text>
                        {similarFit.map((sf) => (
                          <Pressable
                            key={`sfit-${sf.part.id}`}
                            onPress={() => store.navigate('CatalogueDetail', { partId: sf.part.id })}
                            style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingVertical: 6, borderTopWidth: 1.5, borderTopColor: COLORS.borderSoft }}
                          >
                            <CategoryBadge category={partTypeLabel(sf.part) || 'PART'} size={34} />
                            <View style={{ flex: 1, minWidth: 0 }}>
                              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }} numberOfLines={1}>
                                {rowTitle(sf.part)}
                              </Text>
                              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={2}>
                                {sf.groups.map((g) => `${g.make}: ${g.models.map((m) => m.model).join(', ')}`).join(' · ')}
                              </Text>
                            </View>
                            <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.purple }}>→</Text>
                          </Pressable>
                        ))}
                      </>
                    ) : null}
                  </>
                )}
              </NBCard>
            </ErrorBoundary>

            {/* ── 6. Full compatibility (paged) ──────────────────────────── */}
            {/* v1.3.0: each heavy section has its OWN boundary, so one bad
                section shows a short line instead of taking the screen down. */}
            <ErrorBoundary where="catalogue-detail-fitment" title="Fitment rows could not be shown" help="The rest of the part is fine.">
            <NBCard style={{ gap: 6 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>
                ALL FITMENT ROWS{compatTotal ? ` — ${compatTotal}` : ''}
              </Text>
              {compatLoading && compatRows.length === 0 ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <ActivityIndicator size="small" color={COLORS.purple} />
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>Loading the fitment list…</Text>
                </View>
              ) : null}
              {safeCompatRows.length ? (
                <>
                  <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>
                    {compatSummary(part, store.catalogueFilters.model || undefined)}
                  </Text>
                  {safeCompatRows.map((c, i) => (
                    <View key={`${c.make}-${c.model}-${c.year}-${i}`} style={{ flexDirection: 'row', gap: 8, paddingVertical: 3, borderTopWidth: i === 0 ? 0 : 1.5, borderTopColor: COLORS.borderSoft }}>
                      <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black, flex: 1 }} numberOfLines={1}>
                        {rowLine(c)}
                      </Text>
                      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                        {[yearLine(c), c.fuel, c.confidence ? `${Math.round(c.confidence > 1 ? c.confidence : c.confidence * 100)}% match` : ''].filter(Boolean).join(' · ') || '—'}
                      </Text>
                    </View>
                  ))}
                  <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted, marginTop: 2 }}>
                    Showing {safeCompatRows.length} of {Math.max(compatTotal, safeCompatRows.length)} rows
                    {part.compatibleModelCount ? ` · catalogue states ${part.compatibleModelCount} compatible models` : ''}
                    {' '}· pages of {COMPAT_PAGE_SIZE}, never the whole table.
                  </Text>
                  {compatHasMore && !compatAll ? (
                    <NBButton
                      title={compatLoading ? 'Loading…' : `View ${Math.min(COMPAT_PAGE_SIZE, Math.max(0, compatTotal - safeCompatRows.length))} more →`}
                      variant="white"
                      loading={compatLoading}
                      onPress={loadMoreCompat}
                    />
                  ) : null}
                  {!compatHasMore && safeCompatRows.length > COMPAT_PAGE_SIZE ? (
                    <NBButton title="Show less ↑" variant="outline" onPress={() => { setCompatAll(false); setCompatRows((r) => r.slice(0, COMPAT_PAGE_SIZE)); }} />
                  ) : null}
                </>
              ) : !compatLoading ? (
                evidence.total ? (
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                    No verified compatibility row — see the evidence below from this part’s own fitment text.
                  </Text>
                ) : (
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                    No vehicle fitment recorded for this part yet — search it by OEM/part number instead.
                  </Text>
                )
              ) : null}
              {/* v1.2.7: parsed fitment text + title mentions, labelled — a
                  part whose text names Ford EcoSport never reads as “no
                  vehicle recorded”. Verified rows above stay separate. */}
              {evidence.parsed.length || evidence.title.length ? (
                <View style={{ gap: 4, borderTopWidth: 1.5, borderTopColor: COLORS.borderSoft, paddingTop: 6 }}>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.8 }}>
                    ALSO NAMED IN THIS PART’S OWN TEXT — NOT VERIFIED ROWS
                  </Text>
                  {evidence.parsed.slice(0, 8).map((e, i) => (
                    <View key={`ev-p-${e.make}-${e.model}-${i}`} style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                      <Sticker text="PARSED" variant="purple" />
                      <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black, flex: 1 }} numberOfLines={1}>
                        {[e.make, e.model].filter(Boolean).join(' ')}
                      </Text>
                      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                        {[e.yearFrom && e.yearTo && e.yearFrom !== e.yearTo ? `${e.yearFrom}–${e.yearTo}` : (e.yearFrom || e.yearTo || ''), e.fuel].filter(Boolean).join(' · ') || 'years not stated'}
                      </Text>
                    </View>
                  ))}
                  {evidence.title.slice(0, 6).map((e, i) => (
                    <View key={`ev-t-${e.make}-${e.model}-${i}`} style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                      <Sticker text="TITLE" variant="white" />
                      <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black, flex: 1 }} numberOfLines={1}>
                        {[e.make, e.model].filter(Boolean).join(' ')}
                      </Text>
                      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>name only</Text>
                    </View>
                  ))}
                </View>
              ) : null}
              {/* v1.3.0: raw catalogue text is cleaned before display; parser
                  notes ("No specific model parsed…"), nulls and JSON leftovers
                  are stripped, and a line that is pure junk is not shown at all. */}
              {!safeCompatRows.length && !compatLoading && cleanFitmentText && !evidence.parsed.length ? (
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.black }}>
                  {cleanFitmentText.slice(0, 220)}
                </Text>
              ) : null}
              <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>
                Fitment evidence: {fitmentLabel}{evidenceLine ? ` · ${evidenceLine}` : ''}. Variant/engine detail is not in this catalogue’s compatibility table, so it is not shown.
              </Text>
            </NBCard>
            </ErrorBoundary>

            {/* ── 7. Replacements (strict) ───────────────────────────────── */}
            <ErrorBoundary where="catalogue-detail-replacements" title="Alternates could not be shown" help="The rest of the part is fine.">
            {replacementsLoading && safeReplacements.length === 0 ? (
              <NBCard style={{ gap: 6 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>REPLACEMENTS / ALTERNATE BRANDS</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <ActivityIndicator size="small" color={COLORS.purple} />
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>Matching OEM numbers and shared fitment…</Text>
                </View>
              </NBCard>
            ) : null}
            {safeReplacements.length ? (
              <NBCard style={{ gap: 8 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>
                  REPLACEMENTS / ALTERNATE BRANDS (up to {DETAIL_REPLACEMENT_LIMIT})
                </Text>
                <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>
                  Only the same OEM number, or the same part type with shared fitment. Same-category parts are never shown as replacements.
                </Text>
                {safeReplacements.map((r) => {
                  const rp = r.part;
                  const rOrigin = originBadge(rp.origin);
                  const rDisc = discountInfo(Number(rp.price) || 0, Number(rp.mrp) || 0);
                  return (
                    <Pressable
                      key={rp.id}
                      onPress={() => store.navigate('CatalogueDetail', { partId: rp.id })}
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7, borderTopWidth: 1.5, borderTopColor: COLORS.borderSoft }}
                    >
                      <CategoryBadge category={partTypeLabel(rp) || 'PART'} size={40} />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }} numberOfLines={1}>
                          {(rp.brand || 'Unknown brand')}{rOrigin.show ? ` · ${rOrigin.kind === 'oem' ? 'OEM' : 'Aftermarket'}` : ''}
                        </Text>
                        <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>
                          {r.reason}{rp.oem ? ` · ${rp.oem}` : ''}
                        </Text>
                      </View>
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>
                          {Number(rp.price) > 0 ? inr(Number(rp.price)) : 'price —'}
                        </Text>
                        {rDisc.has ? <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>{rDisc.pct}% off MRP</Text> : null}
                      </View>
                      <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.purple }}>→</Text>
                    </Pressable>
                  );
                })}
              </NBCard>
            ) : null}

            {!replacementsLoading && rawReplacements.length === 0 ? (
              <NBCard style={{ gap: 6 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>REPLACEMENTS / ALTERNATE BRANDS</Text>
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                  No verified alternate in this catalogue — nothing shares this OEM/part number or the same part type with a matching car.
                  We do not show same-category parts as alternates, because they would not fit.
                </Text>
              </NBCard>
            ) : null}
            {!replacementsLoading && rawReplacements.length > 0 && safeReplacements.length === 0 ? (
              <NBCard style={{ gap: 6 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>REPLACEMENTS / ALTERNATE BRANDS</Text>
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                  {rawReplacements.length} candidate part{rawReplacements.length === 1 ? '' : 's'} were checked and none passed — no verified alternate for this part.
                </Text>
              </NBCard>
            ) : null}
            </ErrorBoundary>

            {/* ── 8. Related parts (deferred, bounded) ───────────────────── */}
            <ErrorBoundary where="catalogue-detail-related" title="Related parts could not be shown" help="The rest of the part is fine.">
            {relatedLoading && safeSimilar.length === 0 ? (
              <NBCard style={{ gap: 6 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>RELATED PARTS</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <ActivityIndicator size="small" color={COLORS.purple} />
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>Looking for related parts…</Text>
                </View>
              </NBCard>
            ) : null}
            {safeSimilar.length ? (
              <NBCard style={{ gap: 8 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>
                  RELATED PARTS (up to {DETAIL_RELATED_LIMIT})
                </Text>
                <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>
                  Related — not interchangeable with this part.
                </Text>
                {safeSimilar.map((s) => (
                  <Pressable
                    key={s.part.id}
                    onPress={() => store.navigate('CatalogueDetail', { partId: s.part.id })}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 }}
                  >
                    <CategoryBadge category={(s.part && s.part.category) || 'PART'} size={40} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }} numberOfLines={2}>{rowTitle(s.part)}</Text>
                      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>
                        {[(s.part && s.part.brand) || '', s.part && s.part.oem ? `OEM ${s.part.oem}` : '', s.why].filter(Boolean).join(' · ')}
                      </Text>
                    </View>
                    {Number(s.part && s.part.price) > 0 ? (
                      <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>{inr(Number(s.part.price))}</Text>
                    ) : null}
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.purple }}>→</Text>
                  </Pressable>
                ))}
              </NBCard>
            ) : null}

            {!relatedLoading && rawSimilar.length > 0 && safeSimilar.length === 0 ? (
              <NBCard style={{ gap: 6 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>RELATED PARTS</Text>
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                  Nothing related passed the same-type check — no verified related part for this item.
                </Text>
              </NBCard>
            ) : null}
            </ErrorBoundary>

            {/* ── 9. Price compare (strict, same part across brands) ─────── */}
            {safeReplacements.length ? (() => {
              const cmpRows = buildStrictPriceCompare(
                { id: part.id, brand: safeBrand || 'Catalogue', price: safePrice, mrp: safeMrp, name: safeName, oem: safeOem, partNumber: safePartNumber, typeLabel, category: safeCategory, fitModels: safeFitModels },
                safeReplacements.map((x) => ({
                  id: x.part.id,
                  brand: (x.part && x.part.brand) || 'Catalogue',
                  price: Number.isFinite(Number(x.part && x.part.price)) ? Number(x.part.price) : 0,
                  mrp: Number.isFinite(Number(x.part && x.part.mrp)) ? Number(x.part.mrp) : 0,
                  name: (x.part && x.part.name) || '',
                  oem: (x.part && x.part.oem) || '',
                  partNumber: (x.part && x.part.partNumber) || '',
                  typeLabel: partTypeLabel(x.part),
                  category: (x.part && x.part.category) || '',
                  fitModels: x.part && Array.isArray(x.part.fitModels) ? x.part.fitModels : [],
                })),
              );
              return cmpRows.length > 1 ? (
                <NBCard style={{ gap: 8 }}>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>PRICE COMPARE — SAME PART, ACROSS BRANDS</Text>
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                    Only listings for this same part (same OEM) or the same part type with shared fitment are compared. Tap a row to open it.
                  </Text>
                  {cmpRows.map((r, idx) => (
                    <Pressable
                      key={`${r.id}-${idx}`}
                      onPress={() => store.navigate('CatalogueDetail', { partId: r.id })}
                      accessibilityLabel={`Open ${r.brand} ${r.name || 'part'} price inr ${r.price || 0}`}
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, borderTopWidth: idx === 0 ? 0 : 1.5, borderTopColor: COLORS.borderSoft }}
                    >
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }} numberOfLines={1}>
                          {r.brand}{r.isCurrent ? ' · this part' : ''}
                        </Text>
                        <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>
                          {r.marginPctVsMrp > 0 ? `${r.marginPctVsMrp}% below MRP` : 'no MRP in catalogue'}
                          {r.savingVsSamePart > 0 ? ` · save ${inr(r.savingVsSamePart)} vs highest for this part` : ''}
                        </Text>
                      </View>
                      {r.isCheapestWithPrice ? <Sticker text="CHEAPEST" variant="lime" /> : null}
                      <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>
                        {r.price > 0 ? inr(r.price) : 'price —'}
                      </Text>
                      <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.purple }}>→</Text>
                    </Pressable>
                  ))}
                </NBCard>
              ) : null;
            })() : null}

            {/* ── 10. Features & specification (real fields only) ────────── */}
            {specList.length || prose.length ? (
              <NBCard style={{ gap: 2 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>FEATURES & SPECIFICATION</Text>
                {specList.map((r) => <SpecRow key={r.label} label={r.label} value={r.value} />)}
                {safeOem || safePartNumber || safeBarcode ? (
                  <>
                    {safeOem ? <SpecRow label="OEM number" value={safeOem} /> : null}
                    {safePartNumber ? <SpecRow label="Part number" value={safePartNumber} /> : null}
                    {safeBarcode ? <SpecRow label="Barcode / EAN-UPC" value={safeBarcode} /> : null}
                  </>
                ) : null}
                {part.fitmentText ? <SpecRow label="Fitment (catalogue text)" value={part.fitmentText} /> : null}
                {part.source ? <SpecRow label="Source" value={part.source} /> : null}
                {sourceUrl ? (
                  <Pressable onPress={() => openLink(sourceUrl)} accessibilityLabel="Open the catalogue source link">
                    <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.purple, textDecorationLine: 'underline', marginTop: 4 }}>Open source page ↗</Text>
                  </Pressable>
                ) : null}
                {prose.map((p, i) => (
                  <Text key={i} style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, marginTop: i === 0 ? 6 : 4 }}>{p}</Text>
                ))}
                <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted, marginTop: 6 }}>
                  Only fields present in the catalogue are listed. Country, weight, dimensions, manufacturer address and warranty appear here
                  automatically when an enrichment import supplies them — this file does not contain them.
                </Text>
              </NBCard>
            ) : null}

            {/* ── 11. Seller offers / price history: hidden (no data) ────── */}
            {sections.offers ? (
              <NBCard style={{ gap: 4 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>SELLER OFFERS</Text>
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>Offers table present in this catalogue — not yet read by this build.</Text>
              </NBCard>
            ) : null}
            {sections.priceHistory ? (
              <NBCard style={{ gap: 4 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>PRICE HISTORY</Text>
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>Price history table present in this catalogue — not yet read by this build.</Text>
              </NBCard>
            ) : null}
          </>
        )}
      </View>
    </ScrollView>
  );
}

/**
 * Detail screen = boundary + screen. A throw while opening a part (bad row,
 * missing fields, catalogue error) shows a recoverable card with Retry and a
 * working Back button, and is logged locally — it can never force-close the app
 * or trap the user (v1.2.5, kept in v1.2.6).
 */
export function CatalogueDetailScreen({ params }: { params: { partId?: string } }) {
  const store = useStore();
  return (
    <ErrorBoundary
      where="catalogue-detail"
      title="This catalogue part hit a problem"
      help="Your inventory, bills and settings are untouched. Go back and open another part, or try again."
      actions={[{ title: '← Back to catalogue', variant: 'black', onPress: () => store.goBack() }]}
    >
      <CatalogueDetailInner params={params} />
    </ErrorBoundary>
  );
}
