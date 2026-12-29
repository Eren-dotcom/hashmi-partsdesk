// Offline catalogue part detail — specs, full compatibility list, similar /
// alternate parts, and Add to Inventory (prefills the AddPart form; the user
// confirms quantity and prices there — nothing is added automatically).

import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { F, NBButton, NBCard, ScreenHeader, Sticker } from '../components';
import { CategoryBadge } from '../art';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { isSaved, getFavourites, toggleFavourite, recordViewed } from '../localLists';
import { inr, resolveSellingPrice } from '../format';
import {
  DETAIL_COMPAT_LIMIT, DETAIL_RELATED_LIMIT,
  getCataloguePartDetail, getCataloguePartRelated,
  type CatalogueDetail as CatalogueDetailData, type CatalogueSimilar,
} from '../catalogue';
import { logLocalError } from '../errorLog';
import { ErrorBoundary } from '../ErrorBoundary';
import { getItemByCode } from '../db';
import { cataloguePartToDraft, cataloguePartType, compatSummary, isPlaceholderImageUrl, type CataloguePart } from '../semantic';
import { buildStrictPriceCompare } from '../features';
import { fitmentEvidence, fitmentProvenanceLabel } from '../fitment';

function CatalogueDetailInner({ params }: { params: { partId?: string } }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const partId = (params.partId || '').trim();
  const [data, setData] = useState<CatalogueDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [imgBad, setImgBad] = useState(false);
  const [imgReady, setImgReady] = useState(false);
  const [invPrice, setInvPrice] = useState<number | undefined>(undefined);
  // v1.2.1+: star + recently-viewed persistence (local only, clearable).
  const [favourite, setFavourite] = useState(false);
  // Secondary list, loaded AFTER the detail paints (bounded, cancellable).
  const [related, setRelated] = useState<CatalogueSimilar[]>([]);
  const [relatedLoading, setRelatedLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const genRef = useRef(0);

  /**
   * DETAIL-OPEN PATH (v1.2.5).
   * Step 1 (immediate): ONE catalogue row + ≤20 fitment rows. A skeleton is on
   * screen before this resolves, so a slow read never looks like a hang.
   * Step 2 (deferred ~150 ms, after paint): ≤12 related parts.
   * Step 3 (cheap, best effort): local stock price + favourites.
   * Every step is guarded, and a newer part id (or unmount) cancels the old one
   * so a late response can never paint over the part the user is looking at.
   */
  useEffect(() => {
    const gen = genRef.current + 1;
    genRef.current = gen;
    setData(null);
    setRelated([]);
    setLoading(true);
    setLoadError('');
    setImgBad(false);
    setImgReady(false);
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
        // Deferred related list — only after the main detail has rendered.
        timer = setTimeout(() => {
          if (genRef.current !== gen) return;
          setRelatedLoading(true);
          void getCataloguePartRelated(partId, DETAIL_RELATED_LIMIT)
            .then((list) => { if (genRef.current === gen) setRelated(Array.isArray(list) ? list : []); })
            .catch(() => { if (genRef.current === gen) setRelated([]); })
            .finally(() => { if (genRef.current === gen) setRelatedLoading(false); });
        }, 150);
        // Bug 4: when this part is stocked, the inventory selling price is THE
        // price (same source Billing/Part Detail charge).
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
      // Stale-response guard: nothing from this run may paint after cleanup.
      if (genRef.current === gen) genRef.current = gen + 1;
    };
  }, [partId, attempt]);

  const retry = useCallback(() => setAttempt((a) => a + 1), []);

  // Every catalogue field is nullable in a 100k-row reference DB: derive safe
  // values ONCE here so no render path can throw on a missing name/price/
  // images/fitment/codes/brand/category/compat/similar.
  const part: CataloguePart | null = data && data.part ? data.part : null;
  const safeName = (part && typeof part.name === 'string' && part.name.trim()) || 'Unnamed part';
  const safePrice = part && Number.isFinite(Number(part.price)) ? Number(part.price) : 0;
  const safeMrp = part && Number.isFinite(Number(part.mrp)) ? Number(part.mrp) : 0;
  const safeFitModels = part && Array.isArray(part.fitModels) ? part.fitModels.filter(Boolean) : [];
  const safeFitMakes = part && Array.isArray(part.fitMakes) ? part.fitMakes.filter(Boolean) : [];
  const safeCompat = part && Array.isArray(part.compat) ? part.compat.filter(Boolean) : [];
  const safeSimilar = Array.isArray(related) ? related.filter((r) => r && r.part) : [];
  const safeImageUrl = part && typeof part.imageUrl === 'string' ? part.imageUrl : '';
  const safeCategory = (part && typeof part.category === 'string' && part.category) || '';
  const safeBrand = (part && typeof part.brand === 'string' && part.brand) || '';
  const safeOem = (part && typeof part.oem === 'string' && part.oem) || '';
  const safePartNumber = (part && typeof part.partNumber === 'string' && part.partNumber) || '';
  const safeBarcode = (part && typeof part.barcode === 'string' && part.barcode) || '';
  // Provenance of this listing's fitment: confirmed compat rows, free-text
  // fitment, a model guessed from the title, or nothing recorded. Never faked.
  const fitmentLabel = fitmentProvenanceLabel(fitmentEvidence({
    fitModels: safeFitModels,
    fitmentText: part && part.fitmentText ? part.fitmentText : '',
    name: safeName === 'Unnamed part' ? '' : safeName,
    description: part && part.description ? part.description : '',
    compat: safeCompat as any,
  }).level);
  // Bug 16: placeholder graphics (e.g. "picture coming soon") never render as a
  // photo — fall back to the clean category badge below. v1.2.5: the hero image
  // is mounted LAZILY (150 ms after paint, one image, downsampled) so opening a
  // part never starts a full-resolution decode storm on the way in.
  const canShowImage = !!safeImageUrl && !imgBad && !isPlaceholderImageUrl(safeImageUrl);
  useEffect(() => {
    if (!canShowImage) { setImgReady(false); return; }
    const t = setTimeout(() => setImgReady(true), 150);
    return () => clearTimeout(t);
  }, [canShowImage, safeImageUrl]);
  const shownImage = canShowImage && imgReady ? safeImageUrl : '';
  const sellPrice = resolveSellingPrice(safePrice, invPrice);
  const offPct = safeMrp > sellPrice && sellPrice > 0 && safeMrp > 0
    ? Math.round(((safeMrp - sellPrice) / safeMrp) * 100)
    : 0;

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 96 }}>
      <ScreenHeader
        title="Catalogue Part"
        subtitle="Bundled offline reference · not your stock"
        onBack={store.goBack}
        badge={<Sticker text="OFFLINE" variant="purple" />}
      />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        {loading ? (
          // Skeleton shell: header + card frame paint immediately.
          <View style={{ gap: 12 }} accessibilityLabel="Loading catalogue part">
            <View style={{ height: 180, borderRadius: 24, backgroundColor: COLORS.surface, borderWidth: 1, borderColor: COLORS.borderSoft }} />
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
            {/* Photo */}
            <View style={{
              borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 24, backgroundColor: COLORS.white,
              alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
              shadowColor: COLORS.black, shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.10, shadowRadius: 8, elevation: 2,
            }}>
              {shownImage ? (
                <Image
                  source={{ uri: shownImage }}
                  style={{ width: '100%', height: 220 }}
                  resizeMode="cover"
                  resizeMethod="resize"
                  fadeDuration={0}
                  onError={() => setImgBad(true)}
                />
              ) : (
                <View style={{ alignItems: 'center', gap: 6, padding: 28 }}>
                  <CategoryBadge category={safeCategory || 'PART'} size={110} />
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>NO PHOTO IN CATALOGUE</Text>
                </View>
              )}
            </View>

            <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <Pressable
                onPress={() => { void toggleFavourite({ id: part.id, name: safeName === 'Unnamed part' ? (safePartNumber || part.id) : safeName }).then((list) => setFavourite(isSaved(list, part.id))).catch(() => undefined); }}
                hitSlop={10}
                accessibilityLabel={favourite ? 'Remove from favourites' : 'Add to favourites'}
                style={{ borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5, backgroundColor: COLORS.white }}
              >
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>{favourite ? '★ Saved' : '☆ Save'}</Text>
              </Pressable>
              <Sticker text="CATALOGUE · OFFLINE" variant="purple" />
              {safeBrand ? <Sticker text={safeBrand.toUpperCase().slice(0, 22)} variant="black" /> : null}
              {safeCategory ? <Sticker text={safeCategory.toUpperCase().slice(0, 22)} variant="lime" /> : null}
            </View>

            <View>
              <Text style={{ fontFamily: F.black, fontSize: 24, color: COLORS.black }}>{safeName}</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 6, flexWrap: 'wrap' }}>
                {sellPrice > 0 ? (
                  <>
                    <Text style={{ fontFamily: F.black, fontSize: 26, color: COLORS.black }}>{inr(sellPrice)}</Text>
                    {safeMrp > sellPrice ? (
                      <Text style={{ fontFamily: F.bodyBold, fontSize: 15, color: COLORS.muted, textDecorationLine: 'line-through' }}>{inr(safeMrp)}</Text>
                    ) : null}
                    {offPct > 0 ? <Sticker text={`${offPct}% OFF`} variant="lime" /> : null}
                    <Sticker text={invPrice !== undefined ? 'YOUR PRICE' : 'CATALOGUE PRICE'} variant="black" />
                  </>
                ) : (
                  <Text style={{ fontFamily: F.bodyBold, fontSize: 15, color: COLORS.muted }}>Price not in catalogue — set it when adding</Text>
                )}
              </View>
            </View>

            <NBButton
              title="＋ Add to Inventory →"
              variant="lime"
              onPress={() => store.navigate('AddPart', {
                lookupDraft: cataloguePartToDraft(part, undefined, store.catalogueFilters.model || undefined),
                lookupCode: safeOem || safePartNumber || safeBarcode || part.id,
              })}
              style={{ minHeight: 54 }}
            />
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, textAlign: 'center' }}>
              Prefills the part form (name, OEM, part number, price, photo, fitment) — you confirm quantity & prices. Nothing is added automatically.
            </Text>

            {/* Specs */}
            <NBCard style={{ gap: 2 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>SPECIFICATIONS</Text>
              {[
                ['OEM / part number', safeOem || '—'],
                ['Part number (catalogue)', safePartNumber || '—'],
                ['Barcode / EAN-UPC', safeBarcode || '—'],
                ['Brand', safeBrand || '—'],
                ['Category', safeCategory || '—'],
                ['Fitment evidence', fitmentLabel],
                ...(part.fitmentText ? [['Fitment (catalogue text)', part.fitmentText]] : []),
                ...(part.source ? [['Source', String(part.source)]] : []),
              ].map(([k, v]) => (
                <View key={k} style={{ flexDirection: 'row', gap: 10, paddingVertical: 4 }}>
                  <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted, width: 118, flexShrink: 0 }}>{k}</Text>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black, flex: 1, flexShrink: 1 }}>
                    {k.startsWith('Fitment') ? String(v).replace(/([|;])/g, '$1 ') : v}
                  </Text>
                </View>
              ))}
              {part.description ? (
                <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, marginTop: 6 }}>{part.description}</Text>
              ) : null}
            </NBCard>

            {/* Compatibility */}
            {safeCompat.length ? (
              <NBCard style={{ gap: 4 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>
                  FITS — {safeCompat.length} COMPATIBILITY ROW{safeCompat.length === 1 ? '' : 'S'} SHOWN
                </Text>
                <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>{compatSummary(part, store.catalogueFilters.model || undefined)}</Text>
                {safeCompat.map((c, i) => (
                  <View key={`${c.make}-${c.model}-${c.year}-${i}`} style={{ flexDirection: 'row', gap: 8, paddingVertical: 3, borderTopWidth: i === 0 ? 0 : 1.5, borderTopColor: COLORS.borderSoft }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black, flex: 1 }}>
                      {[c.make, c.model].filter(Boolean).join(' ')}
                    </Text>
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                      {[c.year, c.engine, c.fuel].filter(Boolean).join(' · ') || '—'}
                    </Text>
                  </View>
                ))}
                <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted, marginTop: 4 }}>
                  Fitment is shown up to {DETAIL_COMPAT_LIMIT} rows per part to keep opening a part fast; the full
                  reference list stays in the catalogue file.
                </Text>
              </NBCard>
            ) : safeFitModels.length ? (
              <NBCard style={{ gap: 6 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>FITS</Text>
                <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>
                  {[...new Set(safeFitModels)].slice(0, 12).join(' · ')}
                </Text>
                {safeFitMakes.length ? (
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                    Makes: {[...new Set(safeFitMakes)].slice(0, 8).join(' · ')}
                  </Text>
                ) : null}
              </NBCard>
            ) : (
              <NBCard style={{ gap: 4 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>FITS</Text>
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                  No vehicle fitment recorded for this part yet — search it by OEM/part number instead.
                </Text>
              </NBCard>
            )}

            {/* Price compare — strict same-part comparison only (Bug 20):
                same OEM, or same part type + shared fitment. Every row
                opens that part. No savings claim across different parts. */}
            {safeSimilar.length ? (() => {
              const cmpRows = buildStrictPriceCompare(
                { id: part.id, brand: safeBrand || 'Catalogue', price: safePrice, mrp: safeMrp, name: safeName, oem: safeOem, partNumber: safePartNumber, typeLabel: cataloguePartType(part), category: safeCategory, fitModels: safeFitModels },
                safeSimilar.map((x) => ({
                  id: x.part.id,
                  brand: (x.part && x.part.brand) || 'Catalogue',
                  price: Number.isFinite(Number(x.part && x.part.price)) ? Number(x.part.price) : 0,
                  mrp: Number.isFinite(Number(x.part && x.part.mrp)) ? Number(x.part.mrp) : 0,
                  name: (x.part && x.part.name) || '',
                  oem: (x.part && x.part.oem) || '',
                  partNumber: (x.part && x.part.partNumber) || '',
                  typeLabel: cataloguePartType(x.part),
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

            {/* Similar / alternate parts — deferred, bounded (≤12) */}
            {relatedLoading ? (
              <NBCard style={{ gap: 6 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>SIMILAR / ALTERNATE PARTS</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <ActivityIndicator size="small" color={COLORS.purple} />
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>Looking for alternates…</Text>
                </View>
              </NBCard>
            ) : null}
            {safeSimilar.length ? (
              <NBCard style={{ gap: 8 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>SIMILAR / ALTERNATE PARTS (up to {DETAIL_RELATED_LIMIT})</Text>
                {safeSimilar.map((s) => (
                  <Pressable
                    key={s.part.id}
                    onPress={() => store.navigate('CatalogueDetail', { partId: s.part.id })}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 }}
                  >
                    <CategoryBadge category={(s.part && s.part.category) || 'PART'} size={40} />
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }} numberOfLines={2}>{(s.part && s.part.name) || 'Unnamed part'}</Text>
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
 * or trap the user (v1.2.5).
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
