// ── Shared barcode / QR scanner ────────────────────────────────────────────────
// Used by every flow (dashboard find, Add Part, stock IN/OUT, bulk, billing,
// supplier invoice, PO receive, returns, transfer, low-stock, labels, khata).
// Permission handling is explicit: the pre-permission and denied states render
// a proper explanation screen with manual entry + gallery fallback — the
// scanner NEVER opens as a blank black view.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { F, NBButton, NBInput, QtyStepper, Segmented, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore, type BulkEntry } from '../store';
import { extractCodeFromImage, parseScannedCode, pickPhoto } from '../services';

const BARCODE_TYPES = [
  'qr', 'ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39', 'code93',
  'codabar', 'datamatrix', 'aztec', 'pdf417', 'itf14',
] as const;

export function ScannerScreen() {
  const store = useStore();
  const req = store.scanner;
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const [direction, setDirection] = useState<'IN' | 'OUT'>('IN');
  const [qty, setQty] = useState(1);
  const [torch, setTorch] = useState(false);
  const [manual, setManual] = useState('');
  const [queue, setQueue] = useState<BulkEntry[]>([]);
  const [lastCode, setLastCode] = useState('');
  const [error, setError] = useState('');
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [galleryBusy, setGalleryBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (req) {
      setDirection(req.defaultDirection || 'IN');
      setQueue([]);
      setLastCode('');
      setError('');
      setQty(1);
      setTorch(false);
    }
  }, [req]);

  const handleCode = useCallback(async (rawCode: string) => {
    if (!req) return;
    if (req.mode !== 'bulk' && inFlightRef.current) return; // one apply at a time
    const raw = (rawCode || '').trim();
    if (!raw) return;
    const parsed = parseScannedCode(raw);
    const code = (parsed.sku || raw).trim();
    const now = Date.now();
    if (lastScanRef.current.code === code && now - lastScanRef.current.at < 1800) return;
    lastScanRef.current = { code, at: now };
    setError('');
    setLastCode(code);
    try {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => undefined);
    } catch { /* noop */ }
    if (req.mode === 'bulk') {
      setQueue((prev) => {
        const found = prev.find((e) => e.code.toUpperCase() === code.toUpperCase() && e.direction === direction);
        if (found) {
          return prev.map((e) => (e === found ? { ...e, qty: e.qty + qty } : e));
        }
        return [...prev, { code, qty, direction }];
      });
      return;
    }
    inFlightRef.current = true;
    try {
      await req.onCode(code, qty, direction);
      store.closeScanner();
    } catch (e:any) {
      setError(e?.message || 'Could not apply scan');
      setLastCode('');
    } finally {
      inFlightRef.current = false;
    }
    return;
  }, [req, qty, direction, store]);

  const handleGallery = useCallback(async () => {
    setGalleryBusy(true);
    setError('');
    try {
      const uri = await pickPhoto('gallery');
      if (!uri) return;
      const code = await extractCodeFromImage(uri, store.settings?.ocrApiKey || '');
      if (code) {
        await handleCode(code);
      } else {
        setError('No readable code found in that photo. Type the SKU manually below.');
      }
    } catch (e:any) {
      setError(e?.message || 'Gallery scan failed — type the SKU manually.');
    } finally {
      setGalleryBusy(false);
    }
  }, [handleCode, store.settings]);

  const confirmBulk = useCallback(async () => {
    if (!req?.onBulkConfirm) return;
    setConfirming(true);
    try {
      await req.onBulkConfirm(queue);
      store.closeScanner();
    } catch (e:any) {
      setError(e?.message || 'Could not confirm bulk scan');
    } finally {
      setConfirming(false);
    }
  }, [queue, req, store]);

  if (!req) return null;

  const topPadding = insets.top + 10;

  // ── Permission states (never a blank black screen) ───────────────────────────
  if (!permission || !permission.granted) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: topPadding, paddingHorizontal: 18, paddingBottom: insets.bottom + 30 }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Text style={{ fontFamily: F.black, fontSize: 20, color: COLORS.black, flex: 1, flexShrink: 1, minWidth: 0 }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{req.title}</Text>
          <Pressable onPress={store.closeScanner} style={closeBtn} android_ripple={{ color: 'rgba(255,255,255,0.3)' }} accessibilityRole="button" accessibilityLabel="Close scanner">
            <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.white }}>✕</Text>
          </Pressable>
        </View>
        <View style={{
          backgroundColor: COLORS.white, borderWidth: 3, borderColor: COLORS.black, borderRadius: 16,
          padding: 18, marginTop: 18, gap: 10,
          shadowColor: COLORS.black, shadowOffset: { width: 4, height: 4 }, shadowOpacity: 1, shadowRadius: 0, elevation: 3,
        }}>
          <Sticker text="CAMERA PERMISSION" variant="purple" />
          <Text style={{ fontFamily: F.black, fontSize: 19, color: COLORS.black }}>
            {permission === null ? 'Checking camera…' : 'Hashmi needs the camera to scan parts'}
          </Text>
          <Text style={{ fontFamily: F.body, fontSize: 14, color: COLORS.muted }}>
            Allow camera permission so you can scan barcodes and QR codes instead of typing. Nothing is recorded or uploaded without your action.
          </Text>
          {permission && !permission.granted && !permission.canAskAgain ? (
            <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.red }}>
              Permission was denied permanently. Open Settings and allow Camera for Hashmi, then come back.
            </Text>
          ) : null}
          <NBButton title="◉ Grant camera permission" onPress={() => void requestPermission()} />
          <NBButton title="Open Settings" variant="white" onPress={() => void Linking.openSettings()} />
        </View>

        <View style={{ marginTop: 18, gap: 10 }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>OR CONTINUE WITHOUT CAMERA</Text>
          <NBInput label="Type SKU / barcode / OEM" value={manual} onChangeText={setManual} placeholder="e.g. HS-BP-2041" autoCapitalize="characters" returnKeyType="go" onSubmitEditing={() => void handleCode(manual)} />
          <NBButton title="Use this code →" variant="black" disabled={!manual.trim()} onPress={() => void handleCode(manual)} />
          <NBButton title={galleryBusy ? 'Reading photo…' : 'Pick code photo from gallery'} variant="white" loading={galleryBusy} onPress={() => void handleGallery()} />
          {error ? <View style={{ backgroundColor: COLORS.white, borderWidth: 3, borderColor: COLORS.black, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.red }}>{error}</Text>
            </View> : null}
        </View>
      </ScrollView>
    );
  }

  // ── Live camera ──────────────────────────────────────────────────────────────
  return (
    <View style={{ flex: 1, backgroundColor: direction === 'OUT' ? COLORS.red : COLORS.lime, paddingTop: topPadding }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingBottom: 10 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ fontFamily: F.black, fontSize: 19, color: COLORS.black, flexShrink: 1 }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{req.title}</Text>
          <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.black, flexShrink: 1 }} numberOfLines={1}>
            QR · EAN-13 · UPC · Code128/39 · DataMatrix
          </Text>
        </View>
        <Pressable onPress={() => setTorch((t) => !t)} style={[miniBtn, torch ? { backgroundColor: COLORS.black } : null]} android_ripple={{ color: 'rgba(10,10,10,0.14)' }} accessibilityRole="button" accessibilityLabel="Toggle torch" accessibilityState={{ selected: torch }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: torch ? COLORS.lime : COLORS.black }}>TORCH</Text>
        </Pressable>
        <Pressable onPress={store.closeScanner} style={[closeBtn, { width: 44, height: 44 }]} android_ripple={{ color: 'rgba(255,255,255,0.3)' }} accessibilityRole="button" accessibilityLabel="Close scanner">
          <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.white }}>✕</Text>
        </Pressable>
      </View>

      <View style={{ flex: 1, marginHorizontal: 14, borderWidth: 3, borderColor: COLORS.black, borderRadius: 18, overflow: 'hidden', backgroundColor: COLORS.black }}>
        {cameraError ? (
          <View style={{ flex: 1, backgroundColor: COLORS.white, alignItems: 'center', justifyContent: 'center', padding: 20, gap: 10 }}>
            <Sticker text="CAMERA ERROR" variant="red" />
            <Text style={{ fontFamily: F.bodyBold, fontSize: 14, color: COLORS.black, textAlign: 'center' }}>{cameraError}</Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, textAlign: 'center' }}>
              Use manual entry or gallery photo below — scanning still works.
            </Text>
          </View>
        ) : (
          <CameraView
            style={{ flex: 1 }}
            facing="back"
            enableTorch={torch}
            barcodeScannerSettings={{ barcodeTypes: [...BARCODE_TYPES] }}
            onBarcodeScanned={(e) => void handleCode(e.data)}
            onCameraReady={() => setCameraReady(true)}
            onMountError={(e) => setCameraError(e.message || 'Camera failed to start')}
          />
        )}
        {/* Scan frame + guidance (shown only once the preview is actually live) */}
        {cameraReady && !cameraError ? (
          <View style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
            <View style={{ width: '72%', maxWidth: 240, aspectRatio: 1 }}>
              <View style={[corner, { top: 0, left: 0, borderTopWidth: 5, borderLeftWidth: 5, borderColor: direction === 'OUT' ? COLORS.red : COLORS.lime }]} />
              <View style={[corner, { top: 0, right: 0, borderTopWidth: 5, borderRightWidth: 5, borderColor: direction === 'OUT' ? COLORS.red : COLORS.lime }]} />
              <View style={[corner, { bottom: 0, left: 0, borderBottomWidth: 5, borderLeftWidth: 5, borderColor: direction === 'OUT' ? COLORS.red : COLORS.lime }]} />
              <View style={[corner, { bottom: 0, right: 0, borderBottomWidth: 5, borderRightWidth: 5, borderColor: direction === 'OUT' ? COLORS.red : COLORS.lime }]} />
              <View style={{ position: 'absolute', left: 14, right: 14, top: '50%', height: 3, backgroundColor: direction === 'OUT' ? COLORS.red : COLORS.lime, borderWidth: 1, borderColor: COLORS.black }} />
            </View>
            <View style={{ marginTop: 10, backgroundColor: COLORS.black, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 5 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.lime }}>
                {req.mode === 'bulk' ? 'Scan… duplicates merge automatically' : 'Point at the barcode / QR'}
              </Text>
            </View>
          </View>
        ) : !cameraError ? (
          <View style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.black }}>
            <ActivityIndicator color={COLORS.lime} size="large" />
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.lime, marginTop: 10 }}>Starting camera…</Text>
          </View>
        ) : null}
      </View>

      {/* Controls sheet */}
      <View style={{
        margin: 14, marginBottom: insets.bottom + 10, backgroundColor: COLORS.white,
        borderWidth: 3, borderColor: COLORS.black, borderRadius: 16, padding: 12, gap: 10,
        shadowColor: COLORS.black, shadowOffset: { width: 4, height: 4 }, shadowOpacity: 1, shadowRadius: 0, elevation: 4,
      }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <View style={{ flex: 1 }}>
            <Segmented
              options={[{ value: 'IN', label: '▼ IN' }, { value: 'OUT', label: '▲ OUT' }]}
              value={direction}
              onChange={setDirection}
              selectedColor={direction === 'OUT' ? COLORS.red : COLORS.lime}
            />
          </View>
          <QtyStepper value={qty} onChange={setQty} min={1} max={999} />
        </View>

        {lastCode ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Sticker text={direction === 'IN' ? 'IN' : 'OUT'} variant={direction === 'IN' ? 'lime' : 'red'} />
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 14, color: COLORS.black }} numberOfLines={1}>
              {lastCode}{req.mode === 'bulk' ? ' ✓ queued' : ''}
            </Text>
          </View>
        ) : null}

        {req.mode === 'bulk' && queue.length > 0 ? (
          <View style={{ gap: 6 }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>
              QUEUE · {queue.length} CODE(S) · {queue.reduce((s, e) => s + e.qty, 0)} PCS
            </Text>
            <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: 118 }} nestedScrollEnabled>
              {queue.map((e, idx) => (
                <View key={`${e.code}-${e.direction}-${idx}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}>
                  <Sticker text={e.direction} variant={e.direction === 'IN' ? 'lime' : 'red'} />
                  <Text style={{ flex: 1, fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }} numberOfLines={1}>{e.code}</Text>
                  <QtyStepper
                    value={e.qty}
                    min={1}
                    max={9999}
                    onChange={(n) => setQueue((prev) => prev.map((q, i) => (i === idx ? { ...q, qty: Math.max(1, n) } : q)))}
                  />
                  <Pressable
                    onPress={() => setQueue((prev) => prev.filter((_, i) => i !== idx))}
                    hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
                    android_ripple={{ color: 'rgba(255,255,255,0.3)' }}
                    accessibilityRole="button" accessibilityLabel="Remove queued code"
                    style={{ width: 40, height: 40, borderRadius: 9, borderWidth: 2.5, borderColor: COLORS.black, backgroundColor: COLORS.red, alignItems: 'center', justifyContent: 'center' }}
                  >
                    <Text style={{ fontFamily: F.black, fontSize: 12, color: COLORS.white }}>✕</Text>
                  </Pressable>
                </View>
              ))}
            </ScrollView>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <NBButton title="Clear" variant="white" onPress={() => setQueue([])} style={{ flex: 1 }} />
              <NBButton title={`Confirm All (${queue.length}) →`} loading={confirming} onPress={() => void confirmBulk()} style={{ flex: 2 }} />
            </View>
          </View>
        ) : null}

        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 2 }}>
            <NBInput label="Manual code" value={manual} onChangeText={setManual} placeholder="Type SKU / OEM…" autoCapitalize="characters" returnKeyType="go" onSubmitEditing={() => void handleCode(manual)} />
          </View>
          <View style={{ flex: 1, justifyContent: 'flex-end' }}>
            <NBButton title="GO" variant="black" disabled={!manual.trim()} onPress={() => void handleCode(manual)} />
          </View>
        </View>
        <NBButton title={galleryBusy ? 'Reading photo…' : '◧ Scan from gallery photo'} variant="white" loading={galleryBusy} onPress={() => void handleGallery()} />
        {error ? <View style={{ backgroundColor: COLORS.white, borderWidth: 3, borderColor: COLORS.black, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.red }}>{error}</Text>
            </View> : null}
        {req.mode === 'single' ? (
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, textAlign: 'center' }}>
            Applies {direction} × {qty} — estimated stock value guarded, never negative.
          </Text>
        ) : null}
        <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted, textAlign: 'center' }}>
          Tip: every total is shown on screen in your chosen language — scan, type qty, done.
        </Text>
      </View>
    </View>
  );
}

const corner = {
  position: 'absolute' as const, width: 44, height: 44, borderColor: COLORS.lime,
};
const closeBtn = {
  width: 44, height: 44, borderRadius: 11, borderWidth: 3, borderColor: COLORS.black,
  backgroundColor: COLORS.red, alignItems: 'center' as const, justifyContent: 'center' as const,
};
const miniBtn = {
  minHeight: 44, paddingHorizontal: 12, borderRadius: 11, borderWidth: 3, borderColor: COLORS.black,
  backgroundColor: COLORS.white, alignItems: 'center' as const, justifyContent: 'center' as const,
};
