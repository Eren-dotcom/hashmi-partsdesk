// Photo search — photograph a part label, OCR the text, then match it
// against local inventory + the offline catalogue with an honest
// confidence level (exact code read → High; word overlap → Medium/Low;
// nothing reliable → None, and we say so — never a guessed match).
// OCR is OFFLINE-FIRST: Google ML Kit (bundled Latin model; Hindi
// Devanagari script selectable) reads the label on-device, and the cloud
// OCR is only a labelled fallback when ML Kit yields nothing. The extracted
// text is always shown EDITABLE with selectable code candidates before any
// match is trusted — OCR results are never auto-saved anywhere.

import { useCallback, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, F, NBButton, NBCard, NBInput, ScreenHeader, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { getItemByCode, searchItemsSimple } from '../db';
import { lookupCatalogueToken, searchCatalogueSemantic, type CatalogueExactHit } from '../catalogue';
import { assessPhotoMatch, extractOcrCandidates, extractOcrSearchTokens, type OcrCandidates, type PhotoMatchAssessment } from '../features';
import { ocrImageSmart, persistPhoto, pickPhoto } from '../services';
import { isMlkitAvailable, type OcrScript } from '../mlkit';
import type { ScoredPart } from '../semantic';
import type { Item } from '../types';
import { inr } from '../format';

export function PhotoSearchScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [photoUri, setPhotoUri] = useState('');
  const [ocrText, setOcrText] = useState('');
  const [manualText, setManualText] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [exactHit, setExactHit] = useState<CatalogueExactHit | null>(null);
  const [localItem, setLocalItem] = useState<Item | null>(null);
  const [hits, setHits] = useState<ScoredPart[]>([]);
  const [tokens, setTokens] = useState<string[]>([]);
  const [assessment, setAssessment] = useState<PhotoMatchAssessment | null>(null);
  const [searched, setSearched] = useState(false);
  const [script, setScript] = useState<OcrScript>('Latin');
  const [ocrSourceLabel, setOcrSourceLabel] = useState('');
  const [candidates, setCandidates] = useState<OcrCandidates | null>(null);
  const [mlkitOk] = useState<boolean>(() => isMlkitAvailable());

  const runMatch = useCallback(async (text: string) => {
    const clean = (text || '').trim();
    if (!clean) return;
    setBusy('match');
    setError('');
    setExactHit(null);
    setLocalItem(null);
    setHits([]);
    setSearched(true);
    const toks = extractOcrSearchTokens(clean);
    setTokens(toks);
    setCandidates(extractOcrCandidates(clean));
    try {
      // Exact code tokens first (catalogue + your stock), honest order.
      let catHit: CatalogueExactHit | null = null;
      let locItem: Item | null = null;
      for (const t of toks.slice(0, 5)) {
        if (!locItem) locItem = await getItemByCode(t).catch(() => null);
        if (!catHit) {
          const r = await lookupCatalogueToken(t).catch(() => null);
          if (r && !r.excludedByFilters) catHit = r.hit;
        }
        if (locItem && catHit) break;
      }
      if (!locItem) {
        const found = await searchItemsSimple(clean, 3).catch(() => [] as Item[]);
        locItem = found[0] || null;
      }
      const sem = await searchCatalogueSemantic(clean, { limit: 6 }).catch(() => null);
      const semHits = sem ? sem.items : [];
      setExactHit(catHit);
      setLocalItem(locItem);
      setHits(semHits);
      const exactCode = catHit
        ? (catHit.matchedOn === 'oem' ? catHit.part.oem : catHit.matchedOn === 'barcode' ? catHit.part.barcode : catHit.part.partNumber)
        : (locItem ? (locItem.sku || locItem.oem || locItem.barcode) : null);
      setAssessment(assessPhotoMatch({
        ocrText: clean,
        exactCode,
        catalogueTitle: catHit ? catHit.part.name : (semHits[0]?.part.name || locItem?.name || ''),
      }));
    } catch (e: any) {
      setError(e?.message || 'Matching failed — try typing the label text below.');
    } finally {
      setBusy('');
    }
  }, []);

  const capture = useCallback(async (kind: 'camera' | 'gallery') => {
    setError('');
    try {
      const uri = await pickPhoto(kind);
      if (!uri) return;
      let saved = uri;
      try { saved = await persistPhoto(uri, 'photo-search'); } catch { /* keep original uri */ }
      setPhotoUri(saved);
      setBusy('ocr');
      try {
        // ML Kit offline-first; cloud only as labelled fallback (see services).
        const res = await ocrImageSmart(saved, store.settings?.ocrApiKey || '', { script });
        setOcrText(res.rawText);
        setOcrSourceLabel(res.sourceLabel || '');
        setManualText(res.rawText); // editable review field, prefilled from OCR
        await runMatch(res.rawText);
      } catch (e: any) {
        setError(`${e?.message || 'OCR failed.'} You can type the label text below instead — matching works offline.`);
      }
    } catch (e: any) {
      setError(e?.message || 'Could not open the photo. Try again or type the label text.');
    } finally {
      setBusy('');
    }
  }, [runMatch, store.settings, script]);

  const confVariant = assessment?.level === 'High' ? 'lime' : assessment?.level === 'Medium' ? 'purple' : 'black';

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }}
      contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: 140 }}>
      <ScreenHeader title="Photo Search" subtitle="Label photo → honest catalogue match" onBack={store.goBack} badge={<Sticker text="OCR" variant="purple" />} />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <NBCard style={{ gap: 10, alignItems: 'stretch' }}>
          {photoUri ? (
            <Image source={{ uri: photoUri }} style={{ width: '100%', height: 190, borderRadius: 16, backgroundColor: COLORS.bg }} resizeMode="cover" />
          ) : (
            <View style={{ minHeight: 120, borderRadius: 16, backgroundColor: COLORS.limeSoft, borderWidth: 1.5, borderColor: COLORS.borderSoft, alignItems: 'center', justifyContent: 'center', padding: 16, gap: 6 }}>
              <Text style={{ fontSize: 34 }}>📷</Text>
              <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted, textAlign: 'center' }}>
                Photograph the part label or barcode box — Hashmi reads the codes and words, then checks your stock and the offline catalogue.
              </Text>
            </View>
          )}
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <NBButton title="📷 Camera" variant="lime" onPress={() => void capture('camera')} style={{ flex: 1 }} />
            <NBButton title="🖼 Gallery" variant="white" onPress={() => void capture('gallery')} style={{ flex: 1 }} />
          </View>
          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.6 }}>LABEL LANGUAGE</Text>
            <Chip label="English · Latin" small selected={script === 'Latin'} onPress={() => setScript('Latin')} />
            <Chip label="हिंदी · Devanagari" small selected={script === 'Devanagari'} onPress={() => setScript('Devanagari')} />
          </View>
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
            {mlkitOk
              ? 'On-device OCR (Google ML Kit) runs first — offline, no cloud key needed. Cloud OCR is only a fallback when the on-device read finds nothing.'
              : 'On-device ML Kit OCR needs a dev/production build (it is not inside Expo Go). In this build the cloud fallback runs when online, and typing the label always works offline.'}
          </Text>
          {ocrSourceLabel ? (
            <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.purple }}>
              Last photo read by {ocrSourceLabel}. Edit the text below and re-check before trusting a match.
            </Text>
          ) : null}
          {busy !== '' ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <ActivityIndicator size="small" color={COLORS.purple} />
              <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted }}>
                {busy === 'ocr' ? 'Reading the label (OCR)…' : 'Matching against stock + catalogue…'}
              </Text>
            </View>
          ) : null}
          {error ? (
            <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.red }}>{error}</Text>
          ) : null}
        </NBCard>

        <NBCard style={{ gap: 8 }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>REVIEW / TYPE THE LABEL (WORKS OFFLINE)</Text>
          <NBInput
            value={manualText}
            onChangeText={setManualText}
            placeholder="e.g. Bosch brake pad BP-1001"
            multiline
            style={{ minHeight: 92, textAlignVertical: 'top' }}
          />
          <NBButton title="Re-check with this text →" variant="black" disabled={!manualText.trim() || busy !== ''} onPress={() => void runMatch(manualText)} />
          {candidates && (candidates.partNumbers.length || candidates.oems.length || candidates.barcodes.length) ? (
            <View style={{ gap: 6 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.6 }}>CANDIDATES READ FROM THE LABEL — TAP TO CHECK ONE</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {candidates.barcodes.map((c) => (
                  <Chip key={`bc-${c}`} label={`▦ ${c}`} small onPress={() => void runMatch(c)} />
                ))}
                {candidates.oems.map((c) => (
                  <Chip key={`oe-${c}`} label={`OEM? ${c}`} small onPress={() => void runMatch(c)} />
                ))}
                {candidates.partNumbers.map((c) => (
                  <Chip key={`pn-${c}`} label={`# ${c}`} small onPress={() => void runMatch(c)} />
                ))}
              </View>
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                Candidates are only what the label-reading found — tap one to verify it against stock/catalogue; nothing is saved automatically.
              </Text>
            </View>
          ) : null}
        </NBCard>

        {assessment && searched ? (
          <NBCard style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Sticker text={`${assessment.level.toUpperCase()} CONFIDENCE`} variant={confVariant} />
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>Match check</Text>
            </View>
            {assessment.reasons.map((r) => (
              <Text key={r} style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>{r}</Text>
            ))}
            {tokens.length ? (
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={2}>
                Codes read from label: {tokens.join(' · ')}
              </Text>
            ) : null}
            {ocrText ? (
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={3}>
                OCR text: {ocrText.replace(/\s+/g, ' ').slice(0, 220)}
              </Text>
            ) : null}
          </NBCard>
        ) : null}

        {localItem ? (
          <Pressable onPress={() => store.navigate('ItemDetail', { itemId: localItem.id })}>
            <NBCard style={{ gap: 4 }}>
              <Sticker text="IN YOUR STOCK" variant="lime" />
              <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }} numberOfLines={2}>{localItem.name}</Text>
              <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }} numberOfLines={1}>
                {[localItem.brand, localItem.sku, localItem.oem && `OEM ${localItem.oem}`].filter(Boolean).join(' · ')}
              </Text>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>
                {inr(localItem.sellingPrice)} · {localItem.qty} {localItem.unit || 'pcs'} in stock
              </Text>
            </NBCard>
          </Pressable>
        ) : null}

        {exactHit ? (
          <Pressable onPress={() => store.navigate('CatalogueDetail', { partId: exactHit.part.id })}>
            <NBCard style={{ gap: 4 }}>
              <Sticker text="EXACT CATALOGUE MATCH" variant="purple" />
              <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }} numberOfLines={2}>{exactHit.part.name}</Text>
              <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }} numberOfLines={1}>
                {[exactHit.part.brand, exactHit.part.oem && `OEM ${exactHit.part.oem}`, exactHit.part.partNumber].filter(Boolean).join(' · ')}
              </Text>
              {exactHit.part.price > 0 ? (
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>{inr(exactHit.part.price)} in catalogue</Text>
              ) : null}
            </NBCard>
          </Pressable>
        ) : null}

        {hits.length ? (
          <NBCard style={{ gap: 8 }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>CATALOGUE SUGGESTIONS</Text>
            {hits.map((h) => (
              <Pressable key={h.part.id} onPress={() => store.navigate('CatalogueDetail', { partId: h.part.id })}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }} numberOfLines={2}>{h.part.name}</Text>
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>
                    {[h.part.brand, h.part.oem && `OEM ${h.part.oem}`, h.reasons[0]].filter(Boolean).join(' · ')}
                  </Text>
                </View>
                {h.part.price > 0 ? <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>{inr(h.part.price)}</Text> : null}
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.purple }}>→</Text>
              </Pressable>
            ))}
          </NBCard>
        ) : null}

        {searched && !busy && !exactHit && !localItem && !hits.length && assessment ? (
          <NBCard style={{ gap: 6, alignItems: 'center' }}>
            <Text style={{ fontSize: 30 }}>🔍</Text>
            <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black, textAlign: 'center' }}>No reliable match found</Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, textAlign: 'center' }}>
              The label text did not match any code or part name we could verify. Try a clearer photo, or search the Catalogue by hand — we never guess a part.
            </Text>
          </NBCard>
        ) : null}
      </View>
    </ScrollView>
  );
}
