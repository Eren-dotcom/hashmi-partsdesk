// ── Shared smart-OCR flow (Home → PhotoSearch, Billing, PhotoSearch) ─────────
// ONE capture→read→match→review pipeline for every photo-label entry point:
// pick/camera → ocrImageSmart (ML Kit on-device first, labelled OCR.space
// fallback only) → matchOcrText (stock exact → offline catalogue exact →
// Search Protocol v2 semantic) → auto-filled editable review fields →
// selectable candidates with honest confidence. NOTHING is written here:
// no stock movement, no cart add, no save happens until a screen's own
// explicit Confirm handler runs.

import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { Chip, F, NBButton, NBCard, NBInput, Sticker } from '../components';
import { COLORS } from '../constants';
import { ocrFieldsSearchText, ocrTokenTiers, type OcrFields } from '../features';
import type { ImageFeatures, PhotoQuality } from '../photoId';
import { inr } from '../format';
import type { OcrScript } from '../mlkit';
import { analyseCapturePhoto, ocrImageSmart, persistPhoto, pickPhotoWithInfo } from '../services';
import { matchOcrText, type SmartOcrCandidate, type SmartOcrMatch } from '../smartOcr';
import { normalizePartCode, type CatalogueFilterInput } from '../semantic';

export type SmartOcrScriptChoice = 'Auto' | OcrScript;

export function useSmartOcrFlow(opts: { apiKey: string; catalogueFilters?: CatalogueFilterInput | null }) {
  const [photoUri, setPhotoUri] = useState('');
  const [ocrText, setOcrText] = useState('');
  const [manualText, setManualText] = useState('');
  const [fields, setFields] = useState<OcrFields | null>(null);
  const [match, setMatch] = useState<SmartOcrMatch | null>(null);
  const [selectedCandidateId, setSelectedCandidateId] = useState('');
  const [busy, setBusy] = useState<'' | 'ocr' | 'match'>('');
  const [error, setError] = useState('');
  const [script, setScript] = useState<SmartOcrScriptChoice>('Auto');
  const [lastKind, setLastKind] = useState<'camera' | 'gallery'>('camera');
  const [ocrSourceLabel, setOcrSourceLabel] = useState('');
  const [photoQuality, setPhotoQuality] = useState<PhotoQuality | null>(null);
  const photoFeaturesRef = useRef<ImageFeatures | null>(null);
  const refFeaturesCache = useRef(new Map<string, ImageFeatures | null>());
  // Sequence guard: rapid re-matches (field edit → re-check) must never let
  // an older, slower match overwrite a newer one.
  const matchSeq = useRef(0);

  const referenceFeaturesFor = useCallback(async (uri: string): Promise<ImageFeatures | null> => {
    const cache = refFeaturesCache.current;
    if (cache.has(uri)) return cache.get(uri) ?? null;
    const analysis = await analyseCapturePhoto(uri).catch(() => null);
    const feats = analysis?.features ?? null;
    cache.set(uri, feats);
    return feats;
  }, []);

  const runMatch = useCallback(async (text: string, f?: OcrFields) => {
    const clean = (text || '').trim();
    const seq = ++matchSeq.current;
    setBusy('match');
    setError('');
    try {
      const m = await matchOcrText(clean, {
        fields: f, catalogueFilters: opts.catalogueFilters || null,
        photoFeatures: photoFeaturesRef.current, referenceFeatures: referenceFeaturesFor,
      });
      if (seq !== matchSeq.current) return null; // superseded by a newer match
      setMatch(m);
      setFields(m.fields);
      if (clean) setManualText(clean);
      // Pre-select only a High/Medium candidate. Low/None stays unselected
      // so the user must compare the top candidates and choose themselves.
      const promotable = m.candidates.find((c) => c.assessment.level === 'High' || c.assessment.level === 'Medium');
      setSelectedCandidateId(promotable ? promotable.id : '');
      return m;
    } catch (e: any) {
      if (seq === matchSeq.current) setError(e?.message || 'Matching failed — type the label text below and re-check (works offline).');
      return null;
    } finally {
      if (seq === matchSeq.current) setBusy('');
    }
  }, [opts.catalogueFilters, referenceFeaturesFor]);

  const readPhoto = useCallback(async (uri: string) => {
    setBusy('ocr');
    setError('');
    try {
      // ML Kit offline-first; cloud only as labelled fallback (see services).
      const res = await ocrImageSmart(uri, opts.apiKey, { script });
      setOcrText(res.rawText);
      setOcrSourceLabel(res.sourceLabel || '');
      setManualText(res.rawText); // editable review field, prefilled from OCR
      await runMatch(res.rawText);
    } catch (e: any) {
      setMatch(null);
      setFields(null);
      setSelectedCandidateId('');
      setError(`${e?.message || 'OCR failed.'} You can type the label text below instead — matching works offline.`);
    } finally {
      setBusy('');
    }
  }, [opts.apiKey, script, runMatch]);

  const capture = useCallback(async (kind: 'camera' | 'gallery') => {
    setLastKind(kind);
    setError('');
    try {
      const picked = await pickPhotoWithInfo(kind);
      if (!picked) return false; // user cancelled the picker — no error, no-op
      let saved = picked.uri;
      try { saved = await persistPhoto(picked.uri, 'photo-search'); } catch { /* keep original uri */ }
      setPhotoUri(saved);
      // Feature 2 quality gate (advisory only): dark/glare/blur/too-small
      // guidance is shown, but reading + manual entry always continue.
      const analysis = await analyseCapturePhoto(saved, { width: picked.width, height: picked.height }).catch(() => null);
      setPhotoQuality(analysis?.quality ?? null);
      photoFeaturesRef.current = analysis?.features ?? null;
      await readPhoto(saved);
      return true;
    } catch (e: any) {
      setError(e?.message || 'Could not open the photo. Try again or type the label text.');
      return false;
    }
  }, [readPhoto]);

  /** Retry the read on the SAME photo when we have one; else re-open picker. */
  const retry = useCallback(async () => {
    if (busy) return;
    if (photoUri) await readPhoto(photoUri);
    else await capture(lastKind);
  }, [busy, photoUri, lastKind, readPhoto, capture]);

  const updateFields = useCallback((patch: Partial<OcrFields>) => {
    setFields((prev) => {
      if (!prev) return prev;
      const next = { ...prev, ...patch };
      // Keep the exact-lookup code list in sync with edited code fields:
      // a cleared/changed OEM must stop being looked up immediately.
      const touchesCodes = patch.oem !== undefined || patch.partNumber !== undefined || patch.barcode !== undefined;
      const compact = (v?: string) => normalizePartCode(v || '');
      const beforeLabelled = new Set([compact(prev.oem), compact(prev.partNumber), compact(prev.barcode)].filter(Boolean));
      const nextLabelled = new Set([compact(next.oem), compact(next.partNumber), compact(next.barcode)].filter(Boolean));
      const codes: string[] = [];
      const push = (c?: string) => {
        const v = (c || '').trim();
        if (!v || codes.some((x) => compact(x) === compact(v))) return;
        codes.push(v);
      };
      push(next.oem); push(next.partNumber); push(next.barcode);
      for (const c of prev.codes) {
        if (touchesCodes && beforeLabelled.has(compact(c)) && !nextLabelled.has(compact(c))) continue;
        push(c);
      }
      return { ...next, codes, searchText: ocrFieldsSearchText({ ...next, codes }) };
    });
  }, []);

  const rematchManual = useCallback(() => void runMatch(manualText), [manualText, runMatch]);
  const rematchFields = useCallback(() => {
    if (!fields) return;
    void runMatch(ocrFieldsSearchText(fields), fields);
  }, [fields, runMatch]);

  const reset = useCallback(() => {
    matchSeq.current++; // invalidate any in-flight match
    photoFeaturesRef.current = null;
    refFeaturesCache.current.clear();
    setPhotoQuality(null);
    setPhotoUri(''); setOcrText(''); setManualText(''); setFields(null);
    setMatch(null); setSelectedCandidateId(''); setError(''); setOcrSourceLabel('');
  }, []);

  const selectedCandidate = useMemo(
    () => (match?.candidates || []).find((c) => c.id === selectedCandidateId) || null,
    [match, selectedCandidateId],
  );

  return {
    photoUri, ocrText, manualText, setManualText,
    fields, updateFields, match, selectedCandidateId, setSelectedCandidateId, selectedCandidate,
    busy, error, script, setScript, lastKind, ocrSourceLabel, photoQuality,
    capture, retry, runMatch, rematchManual, rematchFields, reset,
  };
}

export function SmartOcrScriptChips({ script, onChange }: {
  script: SmartOcrScriptChoice;
  onChange: (s: SmartOcrScriptChoice) => void;
}) {
  return (
    <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.6 }}>LABEL LANGUAGE</Text>
      <Chip label="Auto · EN + हिंदी" small selected={script === 'Auto'} onPress={() => onChange('Auto')} />
      <Chip label="English · Latin" small selected={script === 'Latin'} onPress={() => onChange('Latin')} />
      <Chip label="हिंदी · Devanagari" small selected={script === 'Devanagari'} onPress={() => onChange('Devanagari')} />
    </View>
  );
}

export function SmartOcrCaptureButtons({ onCapture, disabled }: {
  onCapture: (kind: 'camera' | 'gallery') => void;
  disabled?: boolean;
}) {
  return (
    <View style={{ flexDirection: 'row', gap: 8 }}>
      <NBButton title="📷 Camera" variant="lime" disabled={disabled} onPress={() => onCapture('camera')} style={{ flex: 1 }} />
      <NBButton title="🖼 Gallery" variant="white" disabled={disabled} onPress={() => onCapture('gallery')} style={{ flex: 1 }} />
    </View>
  );
}

export function SmartOcrStatus({ busy, error, sourceLabel, onRetry, retryDisabled, quality }: {
  busy: string;
  error: string;
  sourceLabel: string;
  onRetry: () => void;
  retryDisabled?: boolean;
  quality?: PhotoQuality | null;
}) {
  return (
    <View style={{ gap: 8 }}>
      {sourceLabel ? (
        <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.purple }}>
          Last photo read by {sourceLabel}. Edit the text or fields below and re-check before trusting a match.
        </Text>
      ) : null}
      {quality && quality.band !== 'good' && quality.guidance.length ? (
        <View style={{ gap: 2 }}>
          {quality.guidance.map((g) => (
            <Text key={g} style={{ fontFamily: F.bodyBold, fontSize: 11, color: quality.band === 'poor' ? COLORS.red : COLORS.muted }}>⚠ {g}</Text>
          ))}
        </View>
      ) : null}
      {busy !== '' ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <ActivityIndicator size="small" color={COLORS.purple} />
          <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted }}>
            {busy === 'ocr' ? 'Reading the label (OCR)…' : 'Matching against stock + offline catalogue…'}
          </Text>
        </View>
      ) : null}
      {error ? (
        <View style={{ gap: 8 }}>
          <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.red }}>{error}</Text>
          <NBButton title="⟳ Retry photo read" variant="white" disabled={retryDisabled || busy !== ''} onPress={onRetry} />
        </View>
      ) : null}
    </View>
  );
}

/** Auto-filled, fully editable structured fields read from the label. */
export function SmartOcrFieldsReview({ fields, onChange }: {
  fields: OcrFields;
  onChange: (patch: Partial<OcrFields>) => void;
}) {
  const set = (patch: Partial<OcrFields>) => onChange(patch);
  const hints = [
    fields.quantityHint ? `Qty hint ${fields.quantityHint}` : '',
    fields.priceHint ? `Price hint ${inr(fields.priceHint)}` : '',
    fields.mrpHint ? `MRP read ${inr(fields.mrpHint)} (reference only)` : '',
    fields.hindiDetected ? 'Hindi/Devanagari label detected' : '',
    fields.fuel ? `Fuel ${fields.fuel}` : '',
    fields.position ? `${fields.position} side` : '',
  ].filter(Boolean);
  return (
    <NBCard style={{ gap: 8 }}>
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>
        FIELDS READ FROM THE LABEL — CHECK &amp; EDIT
      </Text>
      <NBInput label="Part name" value={fields.partName} onChangeText={(v) => set({ partName: v })} placeholder="Part name read from label" />
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <NBInput label="OEM / part number" value={fields.oem} onChangeText={(v) => set({ oem: v })} placeholder="OEM" autoCapitalize="characters" />
        </View>
        <View style={{ flex: 1 }}>
          <NBInput label="Part no / SKU" value={fields.partNumber} onChangeText={(v) => set({ partNumber: v })} placeholder="SKU" autoCapitalize="characters" />
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <NBInput label="Barcode" value={fields.barcode} onChangeText={(v) => set({ barcode: v })} placeholder="Barcode / EAN" keyboardType="number-pad" />
        </View>
        <View style={{ flex: 1 }}>
          <NBInput label="Brand" value={fields.brand} onChangeText={(v) => set({ brand: v })} placeholder="Brand" />
        </View>
      </View>
      <NBInput label="Fitment (vehicle)" value={fields.fitment} onChangeText={(v) => set({ fitment: v })} placeholder="e.g. Maruti Suzuki Swift 2018-2024" />
      <NBInput label="Category" value={fields.category} onChangeText={(v) => set({ category: v })} placeholder="Brake · Filters · Suspension…" />
      {hints.length ? (
        <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{hints.join(' · ')}</Text>
      ) : null}
      {ocrTokenTiers(fields).length ? (
        <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
          Token confidence (labelled beats guessed): {ocrTokenTiers(fields).map((t) => `${t.text} (${t.tier})`).join(' · ')}
        </Text>
      ) : null}
      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
        These fields only fill the review — nothing is saved or billed until you confirm below.
      </Text>
    </NBCard>
  );
}

const CONF_STYLE: Record<string, 'lime' | 'black' | 'white' | 'purple' | 'red'> = {
  High: 'lime', Medium: 'black', Low: 'white', None: 'red',
};

/** Selectable matched candidates with per-candidate honest confidence. */
export function SmartOcrCandidates({ candidates, selectedId, onSelect }: {
  candidates: SmartOcrCandidate[];
  selectedId: string;
  onSelect: (id: string) => void;
}) {
  if (!candidates.length) return null;
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>
        MATCHES — TAP TO SELECT, CONFIRM TO USE
      </Text>
      {candidates.map((c) => {
        const selected = c.id === selectedId;
        const meta = [
          c.sourceLabel,
          c.brand,
          c.oem ? `OEM ${c.oem}` : '',
          c.partNumber ? `# ${c.partNumber}` : '',
          c.barcode ? `▦ ${c.barcode}` : '',
          c.fitment,
        ].filter(Boolean).join(' · ');
        const priceLine = c.kind === 'stock'
          ? `${inr(c.price)} · ${c.qty ?? 0} in stock`
          : c.price > 0 ? `${inr(c.price)} in catalogue` : 'Price not listed in catalogue';
        return (
          <Pressable
            key={`${c.kind}-${c.id}`}
            onPress={() => onSelect(c.id)}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            accessibilityLabel={`${c.title}, ${c.assessment.level} confidence`}
            style={{
              borderWidth: 1, borderColor: selected ? COLORS.black : COLORS.borderSoft, borderRadius: 16,
              backgroundColor: selected ? COLORS.limeSoft : COLORS.white, padding: 12, gap: 4,
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }} numberOfLines={2}>{c.title}</Text>
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={2}>{meta}</Text>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>{priceLine}</Text>
              </View>
              <Sticker text={selected ? `✓ ${c.assessment.level.toUpperCase()}` : c.assessment.level.toUpperCase()} variant={CONF_STYLE[c.assessment.level] || 'white'} />
            </View>
            {/* Scan Identify: real fitment only — unknown stays unknown. */}
            {c.position ? (
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>Position: {c.position}</Text>
            ) : null}
            {c.suitableCars.length ? (
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.black }}>
                Suitable cars: {c.suitableCars.map((car) => [car.make, car.model, car.yearText].filter(Boolean).join(' ')).join(' · ')}
              </Text>
            ) : (
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                Suitable cars: not recorded for this part — check fitment before confirming.
              </Text>
            )}
            {c.imageSimilarity != null ? (
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                Visual match {Math.round(c.imageSimilarity * 100)}% vs your saved photo — weak signal only; the codes decide.
              </Text>
            ) : null}
            {c.alternatives?.length ? (
              <View style={{ gap: 2, marginTop: 2 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.6 }}>
                  ALTERNATIVES — SAME {((c.partType || 'part').toUpperCase())} / VERIFIED CODE ONLY
                </Text>
                {c.alternatives.slice(0, 4).map((a) => (
                  <Text key={a.id} style={{ fontFamily: F.body, fontSize: 11, color: COLORS.black }}>
                    • {a.title}{a.brand ? ` · ${a.brand}` : ''}{a.price ? ` · ${inr(a.price)}` : ''}{a.via === 'same-code' ? ' · same verified code' : ''}
                  </Text>
                ))}
              </View>
            ) : null}
            {c.mrp > 0 && c.mrp !== c.price ? (
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>MRP ₹{inr(c.mrp)} (reference only — selling price above)</Text>
            ) : null}
            {c.assessment.reasons.slice(0, 2).map((r) => (
              <Text key={r} style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{r}</Text>
            ))}
          </Pressable>
        );
      })}
      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
        Confidence is earned, not guessed: High only for an exact code read from the label; Medium for several fields agreeing; Low/None means compare the candidates yourself.
      </Text>
    </View>
  );
}

/** Manual typing fallback — always available, always works offline. */
export function SmartOcrManualEntry({ value, onChangeText, onRematch, disabled }: {
  value: string;
  onChangeText: (v: string) => void;
  onRematch: () => void;
  disabled?: boolean;
}) {
  return (
    <NBCard style={{ gap: 8 }}>
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>
        REVIEW / TYPE THE LABEL (WORKS OFFLINE)
      </Text>
      <NBInput
        value={value}
        onChangeText={onChangeText}
        placeholder="e.g. Bosch brake pad BP-1001 · OEM 55810-63J00"
        multiline
        style={{ minHeight: 92, textAlignVertical: 'top' }}
      />
      <NBButton title="Re-check with this text →" variant="black" disabled={!value.trim() || disabled} onPress={onRematch} />
      <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
        No photo? Type the code or part name here — matching runs against your stock and the offline catalogue either way.
      </Text>
    </NBCard>
  );
}
