// Part catalog browser (Addendum 5 §2) — search by code/OEM/SKU/name/brand,
// view an entry, add it to inventory (via the lookup review flow), refresh it
// from its source URL (rate-limited, only when the source is a URL), delete it.
// Entries older than 90 days are flagged STALE — never auto-refreshed.

import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, F, NBButton, NBCard, NBInput, ScreenHeader, Sticker } from '../components';
import { CategoryBadge } from '../art';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { countCatalog, deleteCatalogEntry, getCatalogEntry, getCatalogPriceHistory, listCatalog, searchCatalog, upsertCatalogEntry, type CatalogEntry, type CatalogPricePoint } from '../db';
import { fetchProductLink, LinkFetchError } from '../linkfetch';
import { dateFmt, inr} from '../format';
import { isPlaceholderImageUrl } from '../semantic';

const STALE_MS = 90 * 24 * 60 * 60 * 1000;

export function CatalogScreen({ params }: { params?: { query?: string } }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState(params?.query || '');
  const [entries, setEntries] = useState<CatalogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState('');
  const [selected, setSelected] = useState<CatalogEntry | null>(null);
  const [priceHistory, setPriceHistory] = useState<CatalogPricePoint[]>([]);
  const [refreshingId, setRefreshingId] = useState('');

  const load = useCallback(async (q: string) => {
    setLoading(true);
    setLoadErr('');
    try {
      const [list, count] = await Promise.all([
        q.trim() ? searchCatalog(q.trim(), 150) : listCatalog(150),
        countCatalog().catch(() => 0),
      ]);
      setEntries(list);
      setTotal(count);
    } catch (e:any) {
      setEntries([]);
      setLoadErr(e?.message || 'Could not load the catalog');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(query); }, [query, load]);

  useEffect(() => {
    if (!selected) { setPriceHistory([]); return; }
    let alive = true;
    void getCatalogPriceHistory(selected.id).then((h) => { if (alive) setPriceHistory(h); }).catch(() => { if (alive) setPriceHistory([]); });
    return () => { alive = false; };
  }, [selected?.id]);
  useEffect(() => {
    if (selected) {
      void getCatalogEntry(selected.id).then((e) => { if (e) setSelected(e); }).catch(() => undefined);
    }
  }, [store.version]); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshEntry = useCallback(async (e: CatalogEntry) => {
    const src = (e.sourceUrl || '').trim();
    if (!/^https?:\/\//i.test(src)) {
      Alert.alert('No URL to refresh from', `This entry's source is “${e.source || 'saved'}” — not a web page, so there is nothing to re-fetch. Edit it via a new lookup/import if details changed.`);
      return;
    }
    setRefreshingId(e.id);
    try {
      const res = await fetchProductLink(src);
      const m = res.metadata;
      const { entry } = await upsertCatalogEntry({
        code: m.gtin || e.code, oem: m.oem || m.mpn || e.oem, sku: m.sku || e.sku,
        name: m.name || e.name, brand: m.brand || e.brand, category: m.category || e.category,
        imageUrl: m.image || e.imageUrl, price: m.price || e.price,
        currency: m.currency || e.currency, description: m.description || e.description,
        source: `link:${m.domain}`, sourceUrl: src, fetchedAt: res.fetchedAt,
      }, store.user?.name || 'Owner');
      setSelected(entry);
      store.toast('Catalog entry refreshed from source');
      void load(query);
    } catch (err: any) {
      const msg = err instanceof LinkFetchError ? err.message : (err?.message || 'Refresh failed');
      Alert.alert('Could not refresh', msg);
    } finally {
      setRefreshingId('');
    }
  }, [load, query, store]);

  const deleteEntry = useCallback((e: CatalogEntry) => {
    Alert.alert('Delete catalog entry?', `“${e.name || e.sku || e.oem}” will be removed from the catalog${store.syncStatus.state !== 'not-configured' ? ' on both phones at next sync' : ''}. Inventory parts are NOT affected.`, [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive',
        onPress: () => void (async () => {
          await deleteCatalogEntry(e.id);
          setSelected(null);
          store.toast('Catalog entry deleted');
          void load(query);
        })(),
      },
    ]);
  }, [load, query, store]);

  const now = Date.now();

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 86 }}>
      <ScreenHeader
        title="Part Catalog"
        subtitle={`${total} catalogue parts · works offline`}
        onBack={() => store.goBack()}
        badge={<Sticker text={`${total}`} variant="purple" />}
      />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <NBInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search code, OEM, SKU, name, brand…"
          returnKeyType="search"
        />
        <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {['Swift', 'Baleno', 'Creta', 'Nexon', 'Scorpio', 'XUV700', 'Innova', 'City', 'Punch', 'Venue'].map((mdl) => (
            <Chip key={mdl} label={mdl} selected={query === mdl} onPress={() => setQuery(query === mdl ? '' : mdl)} small />
          ))}
        </ScrollView>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <NBButton title="🔗 Import from link" variant="lime" onPress={() => store.navigate('LinkImport', {})} style={{ flex: 1, paddingVertical: 10, minHeight: 46 }} />
          <NBButton title="▦ Bulk import" variant="white" onPress={() => store.navigate('BulkImport', {})} style={{ flex: 1, paddingVertical: 10, minHeight: 46 }} />
        </View>

        {selected ? (
          <CatalogDetail
            priceHistory={priceHistory}
            entry={selected}
            refreshing={refreshingId === selected.id}
            onClose={() => setSelected(null)}
            onAdd={() => {
              const code = selected.code || selected.oem || selected.sku;
              if (code) store.navigate('CodeLookup', { code });
              else store.navigate('AddPart', { lookupDraft: { name: selected.name, brand: selected.brand, category: selected.category, fitment: selected.fitment, price: selected.price > 0 ? selected.price : undefined } });
            }}
            onRefresh={() => void refreshEntry(selected)}
            onDelete={() => deleteEntry(selected)}
          />
        ) : null}

        {loadErr ? (
          <NBCard style={{ gap: 8 }}>
            <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.red }}>⚠ LOAD FAILED</Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>{loadErr}</Text>
            <NBButton title="↻ Retry" onPress={() => void load(query)} />
          </NBCard>
        ) : null}
        {loading ? (
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', padding: 8 }}>
            <ActivityIndicator size="small" color={COLORS.purple} />
            <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>Loading catalog…</Text>
          </View>
        ) : entries.length === 0 ? (
          <NBCard style={{ gap: 6 }}>
            <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>
              {query.trim() ? 'No catalog match' : 'Catalog is empty'}
            </Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
              {query.trim()
                ? 'Try a shorter code/OEM/brand, or import the part from a link below.'
                : 'Entries appear here when you Apply a lookup candidate, import a product link, or bulk-import a supplier list — then every scan/search finds them offline.'}
            </Text>
            <NBButton title="🔗 Import from link" variant="lime" onPress={() => store.navigate('LinkImport', {})} style={{ marginTop: 4 }} />
          </NBCard>
        ) : (
          entries.map((e) => (
            <CatalogRow
              key={e.id}
              entry={e}
              stale={e.source !== 'seed' && e.fetchedAt > 0 && now - e.fetchedAt > STALE_MS}
              selected={selected?.id === e.id}
              onPress={() => setSelected(selected?.id === e.id ? null : e)}
            />
          ))
        )}

        {entries.length > 0 ? (
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, textAlign: 'center' }}>
            Showing up to 150 newest matches. Entries over 90 days old are flagged STALE and never auto-refreshed.
          </Text>
        ) : null}
      </View>
    </ScrollView>
  );
}

function CatalogRow({ entry, stale, selected, onPress }: { entry: CatalogEntry; stale: boolean; selected: boolean; onPress: () => void }) {
  const [imgBad, setImgBad] = useState(false);
  const rawImg = entry.imageLocal || entry.imageUrl || '';
  const imgUri = rawImg && !imgBad && !isPlaceholderImageUrl(rawImg) ? rawImg : '';
  const codes = [entry.code, entry.oem, entry.sku].filter(Boolean).join(' · ');
  return (
    <Pressable onPress={onPress} accessibilityLabel={`Catalog entry ${entry.name}`}>
      <NBCard style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start', backgroundColor: selected ? COLORS.lime : COLORS.white }}>
        {imgUri ? (
          <Image source={{ uri: imgUri }} style={{ width: 56, height: 56, borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 12, backgroundColor: COLORS.bg }} resizeMode="cover" onError={() => setImgBad(true)} />
        ) : (
          <CategoryBadge category={entry.category || 'PART'} size={56} />
        )}
        <View style={{ flex: 1, gap: 3 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
            <Sticker text="CATALOG" variant="purple" />
            {entry.source ? <Sticker text={entry.source === 'seed' ? 'SEED · REFERENCE' : entry.source.toUpperCase().slice(0, 26)} variant={entry.source === 'seed' ? 'purple' : 'black'} /> : null}
            {stale ? <Sticker text="STALE >90D" variant="red" /> : null}
          </View>
          <Text style={{ fontFamily: F.black, fontSize: 14, color: COLORS.black }} numberOfLines={2}>{entry.name || '(no name saved)'}</Text>
          {codes ? <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.black }} numberOfLines={1}>{codes}</Text> : null}
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>
            {entry.brand ? `${entry.brand} · ` : ''}fetched {entry.fetchedAt ? dateFmt(entry.fetchedAt) : '—'}
            {entry.price > 0 ? ` · ${entry.currency || '₹'}${entry.price}` : ''}
          </Text>
        </View>
      </NBCard>
    </Pressable>
  );
}

function CatalogDetail({ entry, refreshing, priceHistory, onClose, onAdd, onRefresh, onDelete }: {
  entry: CatalogEntry; refreshing: boolean; priceHistory?: CatalogPricePoint[];
  onClose: () => void; onAdd: () => void; onRefresh: () => void; onDelete: () => void;
}) {
  const [imgBad, setImgBad] = useState(false);
  const detailUri = entry.imageLocal || entry.imageUrl || '';
  const stale = entry.source !== 'seed' && entry.fetchedAt > 0 && Date.now() - entry.fetchedAt > STALE_MS;
  const isUrl = /^https?:\/\//i.test(entry.sourceUrl || '');
  const rows: Array<[string, string]> = [
    ['Code / GTIN', entry.code], ['OEM', entry.oem], ['SKU', entry.sku],
    ['Brand', entry.brand], ['Category', entry.category], ['Fitment', entry.fitment],
    ['Price', entry.price > 0 ? `${entry.currency || '₹'}${entry.price}` : ''],
    ['Source', entry.source], ['Fetched', entry.fetchedAt ? dateFmt(entry.fetchedAt) : ''],
    ['Updated', entry.updatedAt ? dateFmt(entry.updatedAt) : ''],
    ['Saved by', entry.createdBy],
  ].filter(([, v]) => !!v) as Array<[string, string]>;
  return (
    <NBCard style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>CATALOG ENTRY</Text>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          {entry.source === 'seed' ? <Sticker text="SEED · REFERENCE" variant="purple" /> : null}
          {stale ? <Sticker text="STALE >90D" variant="red" /> : null}
          <Pressable onPress={onClose} hitSlop={8} accessibilityLabel="Close catalog entry">
            <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.red }}>✕</Text>
          </Pressable>
        </View>
      </View>
      {detailUri && !imgBad && !isPlaceholderImageUrl(detailUri) ? (
        <Image source={{ uri: detailUri }} style={{ width: '100%', height: 170, borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 14, backgroundColor: COLORS.bg }} resizeMode="cover" onError={() => setImgBad(true)} />
      ) : null}
      <Text style={{ fontFamily: F.black, fontSize: 17, color: COLORS.black }}>{entry.name || '(no name saved)'}</Text>
      {rows.map(([k, v]) => (
        <View key={k} style={{ flexDirection: 'row', gap: 8 }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, width: 92 }}>{k}</Text>
          <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black, flex: 1 }}>{v}</Text>
        </View>
      ))}
      {entry.sourceUrl ? (
        <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={2}>Source URL: {entry.sourceUrl}</Text>
      ) : null}
      {entry.description ? (
        <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }} numberOfLines={5}>{entry.description}</Text>
      ) : null}
      {priceHistory && priceHistory.length > 0 ? (
        <View style={{ gap: 3 }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted }}>PRICE HISTORY (this phone)</Text>
          {priceHistory.map((pt, i) => (
            <Text key={i} style={{ fontFamily: F.body, fontSize: 12, color: COLORS.black }}>
              {inr(pt.price)}{pt.sourceUrl ? ` · ${pt.sourceUrl}` : ''} · {dateFmt(pt.fetchedAt)}
            </Text>
          ))}
        </View>
      ) : null}
      <NBButton title="＋ Add to inventory (review first)" onPress={onAdd} style={{ minHeight: 50 }} />
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <NBButton
          title={isUrl ? '↻ Refresh from source' : 'No source URL'}
          variant="white"
          loading={refreshing}
          disabled={!isUrl}
          onPress={onRefresh}
          style={{ flex: 1 }}
        />
        <NBButton title="🗑 Delete" variant="black" textStyle={{ color: COLORS.white }} onPress={onDelete} style={{ flex: 1 }} />
      </View>
      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
        Refresh re-fetches the source URL once (robots + rate limits apply) and updates this entry — it never touches inventory.
      </Text>
    </NBCard>
  );
}
