// Photo search — photograph a part label, OCR it automatically, extract
// structured fields, then match against local stock + the OFFLINE catalogue
// (Search Protocol v2) with honest per-candidate confidence. Shared smart-OCR
// pipeline (src/screens/SmartOcr.tsx + src/smartOcr.ts): ML Kit on-device is
// tried first (Auto = Latin then Devanagari); OCR.space is only a labelled
// internet fallback when the on-device read finds nothing. Results land in
// editable review fields; a candidate must be SELECTED and CONFIRMED by the
// user — confirming only OPENS the part. Nothing is ever auto-saved here.

import { useEffect, useRef } from 'react';
import { Image, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, F, NBButton, NBCard, ScreenHeader, Sticker } from '../components';
import { COLORS } from '../constants';
import { extractOcrCandidates } from '../features';
import { useStore } from '../store';
import {
  SmartOcrCandidates, SmartOcrCaptureButtons, SmartOcrFieldsReview,
  SmartOcrManualEntry, SmartOcrScriptChips, SmartOcrStatus, useSmartOcrFlow,
} from './SmartOcr';

export function PhotoSearchScreen({ params = {} }: { params?: Record<string, any> }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const ocr = useSmartOcrFlow({
    apiKey: store.settings?.ocrApiKey || '',
    catalogueFilters: store.catalogueFilters,
  });

  // Home's Photo/OCR button deep-links here with autoCapture=camera|gallery:
  // the picker opens immediately, OCR runs on return, review is shown.
  const autoRan = useRef(false);
  useEffect(() => {
    const a = params?.autoCapture;
    if ((a === 'camera' || a === 'gallery') && !autoRan.current) {
      autoRan.current = true;
      void ocr.capture(a);
    }
    // ocr object identity changes per render; the ref guards a single run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  const assessment = ocr.match?.assessment || null;
  const confVariant = assessment?.level === 'High' ? 'lime' : assessment?.level === 'Medium' ? 'black' : assessment?.level === 'None' ? 'red' : 'white';
  const labelCandidates = extractOcrCandidates(ocr.manualText || ocr.ocrText);
  const selected = ocr.selectedCandidate;

  const confirmSelected = () => {
    const c = ocr.selectedCandidate;
    if (!c) return;
    if (c.kind === 'stock' && c.item) {
      store.navigate('ItemDetail', { itemId: c.item.id });
    } else if (c.part) {
      store.navigate('CatalogueDetail', { partId: c.part.id });
    }
  };

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }}
      contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 86 }}>
      <ScreenHeader title="Photo Search" subtitle="Label photo → structured fields → honest catalogue match" onBack={store.goBack} badge={<Sticker text="OCR" variant="purple" />} />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <NBCard style={{ gap: 10, alignItems: 'stretch' }}>
          {ocr.photoUri ? (
            <Image source={{ uri: ocr.photoUri }} style={{ width: '100%', height: 190, borderRadius: 16, backgroundColor: COLORS.bg }} resizeMode="cover" />
          ) : (
            <View style={{ minHeight: 120, borderRadius: 16, backgroundColor: COLORS.limeSoft, borderWidth: 1, borderColor: COLORS.borderSoft, alignItems: 'center', justifyContent: 'center', padding: 16, gap: 6 }}>
              <Text style={{ fontSize: 34 }}>📷</Text>
              <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted, textAlign: 'center' }}>
                Photograph the part label — Hashmi reads the codes, brand, part name and fitment, then checks your stock and the offline catalogue. You review and confirm; nothing saves automatically.
              </Text>
            </View>
          )}
          <SmartOcrCaptureButtons onCapture={(k) => void ocr.capture(k)} disabled={ocr.busy !== ''} />
          <SmartOcrScriptChips script={ocr.script} onChange={ocr.setScript} />
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
            Label text is read first on-device with ML Kit OCR when available; if that read finds nothing, OCR.space reads it over the internet (needs connection + the key from Settings — the free shared key works, rate-limited). The result label below says which engine read it. Typing the label always works offline.
          </Text>
          <SmartOcrStatus
            busy={ocr.busy} error={ocr.error} sourceLabel={ocr.ocrSourceLabel} quality={ocr.photoQuality}
            onRetry={() => void ocr.retry()} retryDisabled={ocr.busy !== ''}
          />
        </NBCard>

        {ocr.fields ? (
          <>
            <SmartOcrFieldsReview fields={ocr.fields} onChange={ocr.updateFields} />
            <NBButton
              title="Re-check with edited fields →" variant="white"
              disabled={ocr.busy !== ''} onPress={ocr.rematchFields}
            />
          </>
        ) : null}

        <SmartOcrManualEntry
          value={ocr.manualText}
          onChangeText={ocr.setManualText}
          onRematch={ocr.rematchManual}
          disabled={ocr.busy !== ''}
        />

        {labelCandidates.partNumbers.length || labelCandidates.oems.length || labelCandidates.barcodes.length ? (
          <NBCard style={{ gap: 6 }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.6 }}>CANDIDATES READ FROM THE LABEL — TAP TO CHECK ONE</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {labelCandidates.barcodes.map((c) => (
                <Chip key={`bc-${c}`} label={`▦ ${c}`} small onPress={() => void ocr.runMatch(c)} />
              ))}
              {labelCandidates.oems.map((c) => (
                <Chip key={`oe-${c}`} label={`OEM? ${c}`} small onPress={() => void ocr.runMatch(c)} />
              ))}
              {labelCandidates.partNumbers.map((c) => (
                <Chip key={`pn-${c}`} label={`# ${c}`} small onPress={() => void ocr.runMatch(c)} />
              ))}
            </View>
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
              Candidates are only what the label-reading found — tap one to verify it against stock/catalogue; nothing is saved automatically.
            </Text>
          </NBCard>
        ) : null}

        {assessment && ocr.match ? (
          <NBCard style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Sticker text={`${assessment.level.toUpperCase()} CONFIDENCE`} variant={confVariant} />
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>Match check</Text>
              {ocr.match.exactFound ? <Sticker text="EXACT CODE ✓" variant="lime" /> : null}
            </View>
            {assessment.reasons.map((r) => (
              <Text key={r} style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>{r}</Text>
            ))}
            {assessment.conflicts.length ? (
              <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.red }}>
                ⚠ Labelled fields conflict with the top candidate — compare carefully before confirming.
              </Text>
            ) : null}
            {ocr.fields?.codes.length ? (
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={2}>
                Codes read from label: {ocr.fields.codes.join(' · ')}
              </Text>
            ) : null}
            {ocr.ocrText ? (
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={3}>
                OCR text: {ocr.ocrText.replace(/\s+/g, ' ').slice(0, 220)}
              </Text>
            ) : null}
          </NBCard>
        ) : null}

        {ocr.match?.candidates.length ? (
          <NBCard style={{ gap: 10 }}>
            <SmartOcrCandidates
              candidates={ocr.match.candidates}
              selectedId={ocr.selectedCandidateId}
              onSelect={ocr.setSelectedCandidateId}
            />
            {selected ? (
              <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }} numberOfLines={2}>
                Selected: {selected.title}
                {selected.assessment.level === 'Low' || selected.assessment.level === 'None'
                  ? ' — low confidence, please verify against the physical part'
                  : ''}
              </Text>
            ) : (
              <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted }}>
                Low confidence — no candidate is pre-selected. Compare the matches above and tap the right one; we never force a guess.
              </Text>
            )}
            <NBButton
              title={selected ? `Confirm — open ${selected.kind === 'stock' ? 'stock item' : 'catalogue part'} →` : 'Confirm match'}
              variant="lime"
              disabled={!selected}
              onPress={confirmSelected}
              accessibilityLabel={selected ? `Confirm and open ${selected.title}` : 'Confirm match — select a candidate first'}
            />
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
              Confirming only opens the part. Stock, billing and inventory are never changed from Photo Search.
            </Text>
          </NBCard>
        ) : null}

        {ocr.match && !ocr.busy && !ocr.match.candidates.length && assessment ? (
          <NBCard style={{ gap: 6, alignItems: 'center' }}>
            <Text style={{ fontSize: 30 }}>🔍</Text>
            <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black, textAlign: 'center' }}>No reliable match found</Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, textAlign: 'center' }}>
              The label text did not match any code or part name we could verify in your stock or the offline catalogue. Try a clearer photo, type the label below, or search the Catalogue by hand — we never guess a part.
            </Text>
            <NBButton title="⟳ Retry photo read" variant="white" onPress={() => void ocr.retry()} style={{ alignSelf: 'stretch' }} />
          </NBCard>
        ) : null}
      </View>
    </ScrollView>
  );
}
