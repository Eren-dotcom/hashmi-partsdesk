import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  Platform,
  Linking,
  FlatList,
} from 'react-native';
import { CameraView, useCameraPermissions, BarcodeScanningResult } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation, useRoute } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { useApp } from '../context/AppContext';
import { colors, gradients, radius, spacing } from '../lib/theme';
import { parseScanPayload } from '../lib/utils';
import { GradientButton, OutlineButton, Input, Stepper, Card } from '../components/ui';
import { Item, StockDirection } from '../lib/types';

interface QueueLine {
  code: string;
  item?: Item | null;
  qty: number;
  name: string;
}

export default function ScanScreen() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const { scanContext, setScanContext, repo, showToast, refreshStats } = useApp();
  const ctx = scanContext || route.params?.context || { mode: 'find', title: 'Scan QR / Barcode' };

  const [permission, requestPermission] = useCameraPermissions();
  const [direction, setDirection] = useState<StockDirection>(ctx.direction || 'IN');
  const [torch, setTorch] = useState(false);
  const [manual, setManual] = useState('');
  const [qty, setQty] = useState(1);
  const [showManual, setShowManual] = useState(false);
  const [queue, setQueue] = useState<QueueLine[]>([]);
  const [lastItem, setLastItem] = useState<Item | null>(null);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const lockRef = useRef(false);

  useEffect(() => {
    if (ctx.direction) setDirection(ctx.direction);
  }, [ctx.direction]);

  const haptic = async () => {
    try {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch {
      /* web */
    }
  };

  const handleCode = useCallback(
    async (raw: string) => {
      const now = Date.now();
      const parsed = parseScanPayload(raw);
      const code = parsed.code;
      if (!code) return;

      // debounce duplicate scans 1.5s
      if (lastScanRef.current.code === code && now - lastScanRef.current.at < 1500) return;
      lastScanRef.current = { code, at: now };

      if (lockRef.current) return;
      lockRef.current = true;

      try {
        await haptic();

        // Khata / invoice QR
        if (ctx.mode === 'khata' || code.startsWith('HASHMI|') || ctx.mode === 'find') {
          const inv = await repo.findInvoiceByQr(code);
          if (inv && (ctx.mode === 'khata' || code.startsWith('HASHMI|'))) {
            setScanContext(null);
            nav.replace('InvoiceDetail', { id: inv.id });
            return;
          }
        }

        const existing = await repo.findItemByCode(code);

        if (ctx.mode === 'bulk') {
          setQueue((q) => {
            const idx = q.findIndex((l) => l.code === code);
            if (idx >= 0) {
              const copy = [...q];
              copy[idx] = { ...copy[idx], qty: copy[idx].qty + 1 };
              return copy;
            }
            return [
              ...q,
              {
                code,
                item: existing,
                qty: 1,
                name: existing?.name || parsed.name || code,
              },
            ];
          });
          showToast(existing ? `+1 ${existing.name}` : `Queued ${code}`, 'success');
          return;
        }

        if (ctx.mode === 'invoice') {
          setScanContext(null);
          // Pop scanner then merge scan result onto existing invoice maker (no stacked scanner left behind)
          if (nav.canGoBack()) {
            nav.navigate({
              name: 'NewInvoice',
              params: {
                scannedItemId: existing?.id,
                scannedCode: code,
                scannedMeta: parsed,
                bump: Date.now(),
              },
              merge: true,
            });
          } else {
            nav.replace('NewInvoice', {
              scannedItemId: existing?.id,
              scannedCode: code,
              scannedMeta: parsed,
              bump: Date.now(),
            });
          }
          return;
        }

        if (ctx.mode === 'add') {
          setScanContext(null);
          if (existing) {
            showToast('Item already exists — opening', 'info');
            nav.replace('ItemDetail', { id: existing.id });
          } else {
            nav.replace('AddItem', {
              prefill: {
                barcode: code,
                sku: parsed.sku || code,
                oem: parsed.oem || '',
                name: parsed.name || '',
                brand: parsed.brand || '',
                selling_price: parsed.price || 0,
              },
            });
          }
          return;
        }

        if (ctx.mode === 'in' || ctx.mode === 'out') {
          if (!existing) {
            showToast('Unknown code — add as new item', 'info');
            setScanContext(null);
            nav.replace('AddItem', {
              prefill: {
                barcode: code,
                sku: parsed.sku || code,
                oem: parsed.oem || '',
                name: parsed.name || '',
                brand: parsed.brand || '',
              },
            });
            return;
          }
          setLastItem(existing);
          const res = await repo.adjustStock({
            itemId: existing.id,
            direction,
            qty,
            reason: direction === 'IN' ? 'Scan Stock In' : 'Scan Stock Out',
          });
          if (!res.ok) {
            showToast(res.error, 'error');
          } else {
            showToast(`${direction} ${qty} · bal ${res.balance}`, 'success');
            await refreshStats();
            setLastItem({ ...existing, qty: res.balance });
          }
          return;
        }

        if (ctx.mode === 'po' || ctx.mode === 'receive' || ctx.mode === 'return' || ctx.mode === 'warranty' || ctx.mode === 'transfer' || ctx.mode === 'label' || ctx.mode === 'reorder' || ctx.mode === 'supplier_invoice') {
          setScanContext(null);
          nav.navigate({
            name: ctx.returnTo || 'More',
            params: {
              scannedItemId: existing?.id,
              scannedCode: code,
              scannedMeta: parsed,
              mode: ctx.mode,
              bump: Date.now(),
            },
            merge: true,
          });
          return;
        }

        // find default
        setScanContext(null);
        if (existing) {
          nav.replace('ItemDetail', { id: existing.id });
        } else {
          showToast('Unknown code', 'info');
          nav.replace('AddItem', {
            prefill: {
              barcode: code,
              sku: parsed.sku || code,
              oem: parsed.oem || '',
              name: parsed.name || '',
              brand: parsed.brand || '',
            },
          });
        }
      } finally {
        setTimeout(() => {
          lockRef.current = false;
        }, 600);
      }
    },
    [ctx, direction, qty, nav, repo, setScanContext, showToast, refreshStats]
  );

  const onBarcode = (result: BarcodeScanningResult) => {
    if (result?.data) handleCode(result.data);
  };

  const pickGallery = async () => {
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 1,
      base64: false,
    });
    if (res.canceled || !res.assets?.[0]) return;
    // expo-camera doesn't decode from gallery on all platforms — prompt manual
    showToast('Gallery selected. Enter code manually if auto-detect unavailable.', 'info');
    setShowManual(true);
  };

  const confirmBulk = async () => {
    const lines = queue.filter((l) => l.item?.id).map((l) => ({ itemId: l.item!.id, qty: l.qty }));
    if (ctx.meta?.bulkFor === 'invoice') {
      if (!lines.length) { showToast('No known items in queue', 'error'); return; }
      setQueue([]);
      setScanContext(null);
      nav.navigate({ name: 'NewInvoice', params: { scannedItems: lines, bump: Date.now() }, merge: true });
      return;
    }
    const unknown = queue.filter((l) => !l.item?.id);
    if (!lines.length) {
      showToast(unknown.length ? 'No known items in queue' : 'Queue empty', 'error');
      return;
    }
    const res = await repo.bulkAdjustStock(lines, direction, `Bulk ${direction}`);
    if (!res.ok) showToast(res.error, 'error');
    else {
      showToast(`Bulk ${direction} confirmed`, 'success');
      setQueue([]);
      await refreshStats();
      setScanContext(null);
      nav.goBack();
    }
  };

  const title = ctx.title || (ctx.mode === 'bulk' ? 'Bulk Scan' : 'Scan QR / Barcode');

  if (!permission) {
    return (
      <SafeAreaView style={styles.safe}>
        <Text style={styles.title}>Requesting camera…</Text>
      </SafeAreaView>
    );
  }

  if (!permission.granted) {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.center}>
          <Ionicons name="camera-outline" size={48} color={colors.amber} />
          <Text style={styles.title}>Camera permission needed</Text>
          <Text style={styles.sub}>Hashmi scans QR, EAN-13, UPC-A, Code128/39, DataMatrix for stock IN/OUT.</Text>
          <GradientButton title="Allow Camera" onPress={requestPermission} style={{ marginTop: 16, alignSelf: 'stretch' }} />
          <OutlineButton title="Enter code manually" onPress={() => setShowManual(true)} style={{ marginTop: 12 }} />
          {showManual ? (
            <View style={{ width: '100%', marginTop: 16 }}>
              <Input label="Barcode / QR payload" value={manual} onChangeText={setManual} autoFocus placeholder="Scan or type code" />
              <GradientButton title="Submit" onPress={() => handleCode(manual)} />
            </View>
          ) : null}
          <OutlineButton title="Close" onPress={() => { setScanContext(null); nav.goBack(); }} style={{ marginTop: 12 }} color={colors.textMuted} />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <View style={styles.topBar}>
        <Pressable onPress={() => { setScanContext(null); nav.goBack(); }} hitSlop={10}>
          <Ionicons name="close" size={26} color={colors.text} />
        </Pressable>
        <Text style={styles.title}>{title}</Text>
        <View style={{ width: 26 }} />
      </View>

      {/* IN / OUT toggle */}
      {(ctx.mode === 'in' || ctx.mode === 'out' || (ctx.mode === 'bulk' && ctx.meta?.bulkFor !== 'invoice') || ctx.mode === 'find') && (
        <View style={styles.toggleRow}>
          <Pressable onPress={() => setDirection('IN')} style={[styles.toggle, direction === 'IN' && styles.toggleIn]}>
            <Text style={[styles.toggleText, direction === 'IN' && { color: '#fff' }]}>IN</Text>
          </Pressable>
          <Pressable onPress={() => setDirection('OUT')} style={[styles.toggle, direction === 'OUT' && styles.toggleOut]}>
            <Text style={[styles.toggleText, direction === 'OUT' && { color: '#fff' }]}>OUT</Text>
          </Pressable>
        </View>
      )}

      <View style={styles.cameraWrap}>
        {Platform.OS === 'web' ? (
          <View style={styles.webFallback}>
            <Ionicons name="qr-code-outline" size={64} color={colors.amber} />
            <Text style={styles.sub}>Camera preview limited on web. Use manual entry, or open on Android device.</Text>
            {/* Still try CameraView on web */}
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              enableTorch={torch}
              barcodeScannerSettings={{
                barcodeTypes: ['qr', 'ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39', 'datamatrix', 'code93', 'itf14'],
              }}
              onBarcodeScanned={onBarcode}
            />
          </View>
        ) : (
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            enableTorch={torch}
            barcodeScannerSettings={{
              barcodeTypes: ['qr', 'ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39', 'datamatrix', 'code93', 'itf14'],
            }}
            onBarcodeScanned={onBarcode}
          />
        )}
        <View style={styles.frame}>
          <View style={[styles.corner, styles.tl]} />
          <View style={[styles.corner, styles.tr]} />
          <View style={[styles.corner, styles.bl]} />
          <View style={[styles.corner, styles.br]} />
          <View style={styles.gridIcon}>
            <Ionicons name="grid" size={36} color={colors.amber} />
          </View>
        </View>
      </View>

      {(ctx.mode === 'in' || ctx.mode === 'out') && (
        <View style={styles.qtyRow}>
          <Text style={{ color: colors.textSecondary, fontWeight: '700' }}>Qty</Text>
          <Stepper value={qty} onChange={setQty} min={1} />
        </View>
      )}

      {lastItem ? (
        <Card style={{ marginHorizontal: 16, marginTop: 8 }}>
          <Text style={{ color: colors.text, fontWeight: '800' }}>{lastItem.name}</Text>
          <Text style={{ color: colors.textMuted }}>Balance: {lastItem.qty} · {lastItem.sku}</Text>
        </Card>
      ) : null}

      <View style={styles.actions}>
        <Action icon="layers-outline" label="Bulk Scan" onPress={() => setScanContext({ ...ctx, mode: 'bulk', title: ctx.mode === 'invoice' ? 'Bulk scan → invoice' : 'Bulk Scan', meta: { ...(ctx.meta || {}), bulkFor: ctx.mode === 'invoice' ? 'invoice' : ctx.meta?.bulkFor } })} />
        <Action icon={torch ? 'flash' : 'flash-outline'} label="Torch" onPress={() => setTorch((t) => !t)} />
        <Action icon="images-outline" label="Gallery" onPress={pickGallery} />
        <Action icon="keypad-outline" label="Manual" onPress={() => setShowManual((v) => !v)} />
      </View>

      {showManual ? (
        <View style={{ paddingHorizontal: 16, marginBottom: 8 }}>
          <Input value={manual} onChangeText={setManual} placeholder="Enter barcode / QR text" autoFocus />
          <GradientButton title="Apply Code" onPress={() => handleCode(manual)} />
        </View>
      ) : null}

      {ctx.mode === 'bulk' ? (
        <View style={styles.bulkBox}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8 }}>
            <Text style={{ color: colors.text, fontWeight: '800' }}>Bulk scan queue</Text>
            <Text style={{ color: colors.amber, fontWeight: '800' }}>{queue.reduce((s, l) => s + l.qty, 0)}</Text>
          </View>
          <FlatList
            data={queue}
            keyExtractor={(l, i) => l.code + i}
            style={{ maxHeight: 140 }}
            renderItem={({ item, index }) => (
              <View style={styles.qRow}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.text, fontWeight: '700' }} numberOfLines={1}>{item.name}</Text>
                  <Text style={{ color: colors.textMuted, fontSize: 11 }}>{item.code}{!item.item ? ' · unknown' : ''}</Text>
                </View>
                <Stepper
                  value={item.qty}
                  onChange={(n) =>
                    setQueue((q) => q.map((x, i) => (i === index ? { ...x, qty: n } : x)))
                  }
                />
              </View>
            )}
            ListEmptyComponent={<Text style={{ color: colors.textMuted, textAlign: 'center' }}>Keep scanning, confirm all at once</Text>}
          />
          <GradientButton
            title={ctx.meta?.bulkFor === 'invoice' ? 'Add all to invoice' : `Confirm All ${direction}`}
            onPress={confirmBulk}
            colors={direction === 'IN' ? gradients.green : gradients.red}
            style={{ marginTop: 10 }}
          />
        </View>
      ) : (
        <Text style={styles.hint}>Align code in frame · duplicates ignored · oversell blocked</Text>
      )}
    </SafeAreaView>
  );
}

function Action({ icon, label, onPress }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={styles.action}>
      <View style={styles.actionIcon}>
        <Ionicons name={icon} size={20} color={colors.amber} />
      </View>
      <Text style={styles.actionLabel}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 14, paddingBottom: 8 },
  title: { color: colors.text, fontSize: 18, fontWeight: '800', textAlign: 'center' },
  sub: { color: colors.textSecondary, textAlign: 'center', marginTop: 8, lineHeight: 20 },
  toggleRow: { flexDirection: 'row', alignSelf: 'center', backgroundColor: colors.card, borderRadius: radius.full, padding: 4, marginBottom: 10, borderWidth: 1, borderColor: colors.cardBorder },
  toggle: { paddingHorizontal: 28, paddingTop: 14, paddingBottom: 10, borderRadius: radius.full },
  toggleIn: { backgroundColor: colors.green },
  toggleOut: { backgroundColor: colors.red },
  toggleText: { color: colors.textSecondary, fontWeight: '900', letterSpacing: 1 },
  cameraWrap: {
    marginHorizontal: 16,
    height: 320,
    borderRadius: radius.xl,
    overflow: 'hidden',
    backgroundColor: '#000',
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
  webFallback: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 20 },
  frame: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  corner: { position: 'absolute', width: 36, height: 36, borderColor: colors.amber },
  tl: { top: 24, left: 24, borderTopWidth: 3, borderLeftWidth: 3, borderTopLeftRadius: 8 },
  tr: { top: 24, right: 24, borderTopWidth: 3, borderRightWidth: 3, borderTopRightRadius: 8 },
  bl: { bottom: 24, left: 24, borderBottomWidth: 3, borderLeftWidth: 3, borderBottomLeftRadius: 8 },
  br: { bottom: 24, right: 24, borderBottomWidth: 3, borderRightWidth: 3, borderBottomRightRadius: 8 },
  gridIcon: { width: 64, height: 64, borderRadius: 12, backgroundColor: 'rgba(0,0,0,0.35)', alignItems: 'center', justifyContent: 'center' },
  qtyRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, marginTop: 12 },
  actions: { flexDirection: 'row', justifyContent: 'space-around', paddingVertical: 14 },
  action: { alignItems: 'center', gap: 6, minWidth: 72 },
  actionIcon: { width: 48, height: 48, borderRadius: 24, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.cardBorder, alignItems: 'center', justifyContent: 'center' },
  actionLabel: { color: colors.textSecondary, fontSize: 11, fontWeight: '600' },
  hint: { color: colors.textMuted, textAlign: 'center', fontSize: 12, marginBottom: 12 },
  bulkBox: { margin: 16, padding: 12, backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.cardBorder },
  qRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.cardBorder },
});
