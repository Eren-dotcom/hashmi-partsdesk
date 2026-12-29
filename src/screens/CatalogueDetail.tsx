// Offline catalogue part detail — specs, full compatibility list, similar /
// alternate parts, and Add to Inventory (prefills the AddPart form; the user
// confirms quantity and prices there — nothing is added automatically).

import { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { F, NBButton, NBCard, ScreenHeader, Sticker } from '../components';
import { CategoryBadge } from '../art';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { inr } from '../format';
import { getCataloguePartDetail, type CatalogueDetail as CatalogueDetailData } from '../catalogue';
import { cataloguePartToDraft, compatSummary, type CataloguePart } from '../semantic';
import { comparePartPrices } from '../features';

export function CatalogueDetailScreen({ params }: { params: { partId?: string } }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const partId = params.partId || '';
  const [data, setData] = useState<CatalogueDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [imgBad, setImgBad] = useState(false);

  useEffect(() => {
    let alive = true;
    setImgBad(false);
    setLoading(true);
    void getCataloguePartDetail(partId).then((d) => {
      if (!alive) return;
      setData(d);
      setLoading(false);
    }).catch(() => { if (alive) { setData(null); setLoading(false); } });
    return () => { alive = false; };
  }, [partId]);

  const part: CataloguePart | null = data?.part || null;
  const offPct = part && part.mrp > part.price && part.price > 0
    ? Math.round(((part.mrp - part.price) / part.mrp) * 100)
    : 0;

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: 130 }}>
      <ScreenHeader
        title="Catalogue Part"
        subtitle="Bundled offline reference · not your stock"
        onBack={store.goBack}
        badge={<Sticker text="OFFLINE" variant="purple" />}
      />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        {loading ? (
          <NBCard style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <ActivityIndicator size="small" color={COLORS.purple} />
            <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>Loading catalogue part…</Text>
          </NBCard>
        ) : !part ? (
          <NBCard style={{ gap: 8 }}>
            <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>Part not found in the offline catalogue</Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
              The catalogue may still be preparing, or this part was removed. Your inventory is unaffected.
            </Text>
            <NBButton title="← Back to catalogue" variant="white" onPress={() => store.goBack()} />
          </NBCard>
        ) : (
          <>
            {/* Photo */}
            <View style={{
              borderWidth: 1.5, borderColor: COLORS.borderSoft, borderRadius: 24, backgroundColor: COLORS.white,
              alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
              shadowColor: COLORS.black, shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.10, shadowRadius: 8, elevation: 2,
            }}>
              {part.imageUrl && !imgBad ? (
                <Image source={{ uri: part.imageUrl }} style={{ width: '100%', height: 220 }} resizeMode="cover" onError={() => setImgBad(true)} />
              ) : (
                <View style={{ alignItems: 'center', gap: 6, padding: 28 }}>
                  <CategoryBadge category={part.category || 'PART'} size={110} />
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>NO PHOTO IN CATALOGUE</Text>
                </View>
              )}
            </View>

            <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
              <Sticker text="CATALOGUE · OFFLINE" variant="purple" />
              {part.brand ? <Sticker text={part.brand.toUpperCase().slice(0, 22)} variant="black" /> : null}
              {part.category ? <Sticker text={part.category.toUpperCase().slice(0, 22)} variant="lime" /> : null}
            </View>

            <View>
              <Text style={{ fontFamily: F.black, fontSize: 24, color: COLORS.black }}>{part.name || 'Unnamed part'}</Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 6, flexWrap: 'wrap' }}>
                {part.price > 0 ? (
                  <>
                    <Text style={{ fontFamily: F.black, fontSize: 26, color: COLORS.black }}>{inr(part.price)}</Text>
                    {part.mrp > part.price ? (
                      <Text style={{ fontFamily: F.bodyBold, fontSize: 15, color: COLORS.muted, textDecorationLine: 'line-through' }}>{inr(part.mrp)}</Text>
                    ) : null}
                    {offPct > 0 ? <Sticker text={`${offPct}% OFF`} variant="lime" /> : null}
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
                lookupDraft: cataloguePartToDraft(part),
                lookupCode: part.oem || part.partNumber || part.barcode || part.id,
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
                ['OEM / part number', part.oem || '—'],
                ['Part number (catalogue)', part.partNumber || '—'],
                ['Barcode / EAN-UPC', part.barcode || '—'],
                ['Brand', part.brand || '—'],
                ['Category', part.category || '—'],
                ...(part.fitmentText ? [['Fitment (catalogue text)', part.fitmentText]] : []),
                ...(part.source ? [['Source', part.source]] : []),
              ].map(([k, v]) => (
                <View key={k} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 10, paddingVertical: 4 }}>
                  <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted, flexShrink: 1 }}>{k}</Text>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black, flex: 1, textAlign: 'right' }}>{v}</Text>
                </View>
              ))}
              {part.description ? (
                <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, marginTop: 6 }}>{part.description}</Text>
              ) : null}
            </NBCard>

            {/* Compatibility */}
            {part.compat && part.compat.length ? (
              <NBCard style={{ gap: 4 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>
                  FITS — {part.compat.length} COMPATIBILITY ROW{part.compat.length === 1 ? '' : 'S'}
                </Text>
                <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>{compatSummary(part)}</Text>
                {part.compat.slice(0, 60).map((c, i) => (
                  <View key={`${c.make}-${c.model}-${c.year}-${i}`} style={{ flexDirection: 'row', gap: 8, paddingVertical: 3, borderTopWidth: i === 0 ? 0 : 1.5, borderTopColor: COLORS.borderSoft }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black, flex: 1 }}>
                      {[c.make, c.model].filter(Boolean).join(' ')}
                    </Text>
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                      {[c.year, c.engine, c.fuel].filter(Boolean).join(' · ') || '—'}
                    </Text>
                  </View>
                ))}
                {part.compat.length > 60 ? (
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, marginTop: 4 }}>
                    + {part.compat.length - 60} more shown in full catalogue data.
                  </Text>
                ) : null}
              </NBCard>
            ) : part.fitModels.length ? (
              <NBCard style={{ gap: 6 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>FITS</Text>
                <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>
                  {[...new Set(part.fitModels)].slice(0, 12).join(' · ')}
                </Text>
              </NBCard>
            ) : null}

            {/* Price compare — same part family across brands */}
            {data && data.similar.length ? (
              <NBCard style={{ gap: 8 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>PRICE COMPARE — ACROSS BRANDS</Text>
                {comparePartPrices([
                  { brand: part.brand || 'Catalogue', price: part.price, mrp: part.mrp, name: part.name },
                  ...data.similar.map((x) => ({ brand: x.part.brand || 'Catalogue', price: x.part.price, mrp: x.part.mrp, name: x.part.name })),
                ]).rows.map((r, idx) => (
                  <View key={`${r.brand}-${r.name}-${idx}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4, borderTopWidth: idx === 0 ? 0 : 1.5, borderTopColor: COLORS.borderSoft }}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }} numberOfLines={1}>
                        {r.brand}{r.name === part.name ? ' · this part' : ''}
                      </Text>
                      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>
                        {r.marginPctVsMrp > 0 ? `${r.marginPctVsMrp}% below MRP` : 'no MRP in catalogue'}
                        {r.savingVsMostExpensive > 0 ? ` · save ${inr(r.savingVsMostExpensive)} vs highest` : ''}
                      </Text>
                    </View>
                    {r.isCheapestWithPrice ? <Sticker text="CHEAPEST" variant="lime" /> : null}
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }} numberOfLines={1}>
                      {r.price > 0 ? inr(r.price) : 'price —'}
                    </Text>
                  </View>
                ))}
              </NBCard>
            ) : null}

            {/* Similar / alternate parts */}
            {data && data.similar.length ? (
              <NBCard style={{ gap: 8 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>SIMILAR / ALTERNATE PARTS</Text>
                {data.similar.map((s) => (
                  <Pressable
                    key={s.part.id}
                    onPress={() => store.navigate('CatalogueDetail', { partId: s.part.id })}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 }}
                  >
                    <CategoryBadge category={s.part.category || 'PART'} size={40} />
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }} numberOfLines={2}>{s.part.name}</Text>
                      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>
                        {[s.part.brand, s.part.oem ? `OEM ${s.part.oem}` : '', s.why].filter(Boolean).join(' · ')}
                      </Text>
                    </View>
                    {s.part.price > 0 ? (
                      <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>{inr(s.part.price)}</Text>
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
