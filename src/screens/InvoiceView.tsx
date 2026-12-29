// Invoice detail — PDF share/print, WhatsApp, UPI QR, due payment, photo, return.

import { useCallback, useEffect, useState } from 'react';
import { Alert, Image, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  F, ModalSheet, NBButton, NBCard, NBInput, ScreenHeader, Segmented, Skeleton, Sticker, SuccessCheckPop,
} from '../components';
import { COLORS, PAYMENT_MODES } from '../constants';
import { useStore } from '../store';
import {
  applyInvoicePayment, attachInvoicePhoto, getInvoice, getInvoiceLines, recordKhataPayment,
} from '../db';
import { amountInWordsEn, amountInWordsHi, dateTimeFmt, inr, parseMoney } from '../format';
import type { Invoice, InvoiceLine } from '../types';
import {
  invoiceHtml, openSms, openUpi, openWhatsApp, persistPhoto, pickPhoto, printHtml, printHtmlToPdf,
  qrDataUrl, shareFile, upiPayLink,
} from '../services';

export function InvoiceViewScreen({ params }: { params: { invoiceId?: string; justCreated?: boolean } }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [inv, setInv] = useState<Invoice | null>(null);
  const [lines, setLines] = useState<InvoiceLine[]>([]);
  const [upiQr, setUpiQr] = useState('');
  const [invQr, setInvQr] = useState('');
  const [popKey, setPopKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [payAmt, setPayAmt] = useState('');
  const [payMode, setPayMode] = useState('UPI');
  const [waPhone, setWaPhone] = useState('');

  const load = useCallback(async () => {
    if (!params.invoiceId) return;
    const [i, ls] = await Promise.all([getInvoice(params.invoiceId), getInvoiceLines(params.invoiceId)]);
    setInv(i);
    setLines(ls);
    if (i) {
      qrDataUrl(i.invoiceNo).then(setInvQr).catch(() => setInvQr(''));
    }
    if (i) setWaPhone(i.customerPhone || '');
  }, [params.invoiceId]);

  useEffect(() => { void load(); }, [load, store.version]);
  useEffect(() => { if (params.justCreated) setPopKey(1); }, [params.justCreated]);

  useEffect(() => {
    let live = true;
    (async () => {
      if (inv && store.settings?.upiId && inv.total - inv.paidAmount > 0.001) {
        const qr = await qrDataUrl(upiPayLink(store.settings.upiId, inv.total - inv.paidAmount, inv.invoiceNo)).catch(() => '');
        if (live) setUpiQr(qr);
      } else if (live) setUpiQr('');
    })();
    return () => { live = false; };
  }, [inv, store.settings]);

  const buildPdf = useCallback(async (): Promise<string> => {
    if (!inv || !store.settings) throw new Error('Invoice not ready');
    const words = store.lang === 'hi' ? amountInWordsHi(inv.total) : amountInWordsEn(inv.total);
    const html = invoiceHtml(store.settings, inv, lines, { upiQr: upiQr || undefined, amountWords: words });
    return printHtmlToPdf(html);
  }, [inv, lines, store.settings, store.lang, upiQr]);

  const sharePdf = useCallback(async () => {
    setBusy(true);
    try {
      const uri = await buildPdf();
      const ok = await shareFile(uri, `Invoice ${inv?.invoiceNo}`, 'application/pdf');
      if (!ok) store.toast('Sharing is not available on this device');
    } catch (e:any) {
      store.toast(e?.message || 'PDF failed');
    } finally { setBusy(false); }
  }, [buildPdf, inv, store]);

  const doPrint = useCallback(async () => {
    if (!inv || !store.settings) return;
    setBusy(true);
    try {
      const words = store.lang === 'hi' ? amountInWordsHi(inv.total) : amountInWordsEn(inv.total);
      await printHtml(invoiceHtml(store.settings, inv, lines, { upiQr: upiQr || undefined, amountWords: words }));
    } catch {
      // Fallback: PDF + share sheet (printers pick it up from there).
      try { await sharePdf(); } catch { store.toast('Printing failed on this device'); }
    } finally { setBusy(false); }
  }, [inv, lines, store.settings, store.lang, upiQr, sharePdf, store]);

  const buildInvoiceMessage = useCallback(() => {
    if (!inv) return '';
    const due = inv.total - inv.paidAmount;
    return (
      `Namaste ${inv.customerName},\n` +
      `Invoice ${inv.invoiceNo} · Total ${inr(inv.total)} · Paid ${inr(inv.paidAmount)}` +
      (due > 0.001 ? ` · Due ${inr(due)}` : ' · Fully paid ✓') +
      `\nThank you for shopping with ${store.settings?.shopName || 'Hashmi'}.\n` +
      (due > 0.001 && store.settings?.upiId ? `UPI: ${store.settings.upiId} (${inr(due)} due)` : '') +
      `\nPDF invoice is attached separately via Share/PDF.`
    );
  }, [inv, store.settings]);

  const sendWhatsApp = useCallback(async () => {
    if (!inv) return;
    const phone = (waPhone || inv.customerPhone).trim();
    if (phone.replace(/\D/g, '').length < 10) {
      Alert.alert('Mobile needed', 'Enter the customer mobile number (10-digit) in the field, then tap WhatsApp again.');
      return;
    }
    const ok = await openWhatsApp(phone, buildInvoiceMessage());
    if (!ok) store.toast('Could not open WhatsApp — check the number');
  }, [inv, waPhone, buildInvoiceMessage, store]);

  const sendSms = useCallback(async () => {
    if (!inv) return;
    const phone = (waPhone || inv.customerPhone).trim();
    if (phone.replace(/\D/g, '').length < 10) {
      Alert.alert('Mobile needed', 'Enter the customer mobile number (10-digit) in the field, then tap SMS again.');
      return;
    }
    const ok = await openSms(phone, buildInvoiceMessage());
    if (!ok) store.toast('Could not open SMS — check the number, or use WhatsApp');
  }, [inv, waPhone, buildInvoiceMessage, store]);

  const payDue = useCallback(async () => {
    if (!inv) return;
    const amt = parseMoney(payAmt);
    const due = inv.total - inv.paidAmount;
    if (!(amt > 0)) { store.toast('Enter an amount'); return; }
    if (amt > due + 0.001) { store.toast(`Amount exceeds due ${inr(due)}`); return; }
    setBusy(true);
    try {
      if (inv.customerId) {
        await recordKhataPayment(inv.customerId, amt, payMode, `Payment for ${inv.invoiceNo}`, store.user?.name || 'Owner');
      } else {
        await applyInvoicePayment(inv.id, amt, payMode, store.user?.name || 'Owner');
      }
      store.bump();
      setPayOpen(false);
      setPayAmt('');
      store.toast('Payment recorded ✓');
      setPopKey((k) => k + 1);
      await load();
    } catch (e:any) {
      store.toast(e?.message || 'Payment failed');
    } finally { setBusy(false); }
  }, [inv, payAmt, payMode, store, load]);

  const attachPhoto = useCallback(async (source: 'camera' | 'gallery') => {
    if (!inv) return;
    try {
      const uri = await pickPhoto(source);
      if (!uri) return;
      const saved = await persistPhoto(uri, 'invoice');
      await attachInvoicePhoto(inv.id, saved);
      store.bump();
      store.toast('Invoice photo saved');
      await load();
    } catch (e: any) {
      store.toast(e?.message || 'Could not attach photo');
    }
  }, [inv, store, load]);

  if (!inv) {
    return (
      <View style={{ flex: 1, backgroundColor: COLORS.bg, paddingTop: insets.top + 8 }}>
        <ScreenHeader title="Invoice" onBack={store.goBack} />
        <View style={{ paddingHorizontal: 16, gap: 10, paddingTop: 6 }}><Skeleton height={180} /><Skeleton height={120} /><Skeleton height={56} /></View>
      </View>
    );
  }

  const due = Math.round((inv.total - inv.paidAmount) * 100) / 100;
  const words = store.lang === 'hi' ? amountInWordsHi(inv.total) : amountInWordsEn(inv.total);

  return (
    <View style={{ flex: 1 }}>
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: 120 }}>
      <ScreenHeader
        title={inv.invoiceNo}
        subtitle={dateTimeFmt(inv.createdAt)}
        onBack={store.goBack}
        badge={<Sticker text={inv.status.toUpperCase()} variant={inv.status === 'Paid' ? 'lime' : inv.status === 'Partial' ? 'purple' : 'black'} />}
      />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <NBCard>
          <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>{inv.customerName}</Text>
          <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
            {inv.customerPhone || 'Walk-in'} · {inv.paymentMode || '—'} · {inv.intraState ? 'CGST + SGST' : 'IGST'}
          </Text>
          {inv.customerGstin ? (
            <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>Customer GSTIN: {inv.customerGstin}</Text>
          ) : null}
          <View style={{ marginTop: 8, gap: 2 }}>
            {lines.map((l) => (
              <View key={l.id} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                <Text style={{ flex: 1, fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }} numberOfLines={1}>
                  {l.name} × {l.qty}
                </Text>
                <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>{l.sku}</Text>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>{inr(l.amount)}</Text>
              </View>
            ))}
          </View>
          <View style={{ borderTopWidth: 2, borderTopColor: COLORS.borderSoft, marginTop: 10, paddingTop: 8, gap: 2 }}>
            <Row label="Subtotal" value={inr(inv.subtotal)} />
            <Row label="Discount" value={`− ${inr(inv.discount)}`} />
            <Row label={inv.intraState ? `CGST + SGST` : 'IGST'} value={inr(inv.gstTotal)} />
            <View style={{
              backgroundColor: COLORS.black, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9,
              flexDirection: 'row', justifyContent: 'space-between', marginTop: 6,
            }}>
              <Text style={{ fontFamily: F.black, fontSize: 14, color: COLORS.lime }}>TOTAL</Text>
              <Text style={{ fontFamily: F.black, fontSize: 19, color: COLORS.lime }}>{inr(inv.total)}</Text>
            </View>
            <Row label="Paid" value={inr(inv.paidAmount)} />
            <Row label="Due" value={inr(due)} bold />
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, fontStyle: 'italic', marginTop: 4 }}>{words}</Text>
            {invQr ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 8 }}>
                <Image source={{ uri: invQr }} style={{ width: 76, height: 76, borderWidth: 2.5, borderColor: COLORS.black, borderRadius: 10 }} />
                <View>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>{inv.invoiceNo}</Text>
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>Invoice QR — scan at the till{`
`}to reopen this bill instantly.</Text>
                </View>
              </View>
            ) : null}
          </View>
        </NBCard>

        {due > 0.001 && store.settings?.upiId ? (
          <NBCard style={{ alignItems: 'center', gap: 8 }}>
            <Sticker text="SCAN TO PAY DUE" variant="purple" />
            {upiQr ? (
              <Image source={{ uri: upiQr }} style={{ width: 190, height: 190, borderWidth: 3, borderColor: COLORS.black, borderRadius: 14 }} />
            ) : (
              <Text style={{ fontFamily: F.bodyBold, color: COLORS.muted }}>Preparing QR…</Text>
            )}
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 14, color: COLORS.black }}>
              {inr(due)} · UPI {store.settings.upiId}
            </Text>
            <NBButton title="Pay with UPI app →" onPress={() => { void openUpi(store.settings!.upiId, due, inv.invoiceNo).then((ok) => { if (!ok) store.toast('No UPI app found on this phone — pay using the UPI ID shown above'); }); }} style={{ alignSelf: 'stretch' }} />
          </NBCard>
        ) : due > 0.001 ? (
          <NBCard>
            <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>
              No UPI ID set in Settings — add one to show the payment QR on every invoice.
            </Text>
          </NBCard>
        ) : null}

        <View style={{ flexDirection: 'row', gap: 10 }}>
          <NBButton title="📄 Share PDF" loading={busy} onPress={() => void sharePdf()} style={{ flex: 1 }} />
          <NBButton title="🖨 Print" variant="black" onPress={() => void doPrint()} style={{ flex: 1 }} />
        </View>
        <NBCard>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>SEND INVOICE TO CUSTOMER</Text>
          <View style={{ marginTop: 8 }}>
            <NBInput label="Customer mobile (WhatsApp / SMS)" value={waPhone} onChangeText={setWaPhone} placeholder="10-digit mobile" keyboardType="phone-pad" />
          </View>
          <NBButton title="💬 Send WhatsApp message" variant="lime" onPress={() => void sendWhatsApp()} style={{ marginTop: 8 }} />
          <NBButton title="💬 Send invoice SMS" variant="outline" onPress={() => void sendSms()} style={{ marginTop: 8 }} />
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, marginTop: 6 }}>
            Sends the bill summary + due + UPI id on WhatsApp or SMS. Use Share PDF to attach the file itself.
          </Text>
        </NBCard>

        {due > 0.001 ? (
          <NBButton title={`₹ Record payment (${inr(due)} due)`} variant="purple" onPress={() => { setPayAmt(String(Math.round(due))); setPayOpen(true); }} />
        ) : (
          <View style={{ alignItems: 'center' }}><Sticker text="HISAB CLEAR ✓" variant="lime" /></View>
        )}

        {inv.photoUri ? (
          <NBCard>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black, marginBottom: 8 }}>INVOICE PHOTO</Text>
            <Image source={{ uri: inv.photoUri }} style={{ width: '100%', height: 190, borderRadius: 12, borderWidth: 3, borderColor: COLORS.black }} resizeMode="cover" />
          </NBCard>
        ) : null}
        <NBButton title="📷 Attach invoice photo" variant="white" onPress={() => {
          Alert.alert('Invoice photo', 'Photograph the signed bill copy', [
            { text: '📷 Take photo', onPress: () => void attachPhoto('camera') },
            { text: '🖼 Gallery', onPress: () => void attachPhoto('gallery') },
            { text: 'Cancel', style: 'cancel' },
          ]);
        }} />
        <NBButton title="↩ Return / warranty for this bill" variant="white" onPress={() => store.navigate('Returns', { invoiceId: inv.id })} />
        <NBButton title="＋ New bill" variant="black" onPress={() => store.resetTo('Billing', {})} />
      </View>

      <ModalSheet visible={payOpen} onClose={() => setPayOpen(false)} title="Record payment">
        <View style={{ gap: 10 }}>
          <Text style={{ fontFamily: F.bodyBold, fontSize: 14, color: COLORS.black }}>
            Due {inr(due)} · {inv.invoiceNo}
          </Text>
          <NBInput label="Amount ₹" value={payAmt} onChangeText={setPayAmt} keyboardType="decimal-pad" />
          <Segmented
            options={PAYMENT_MODES.map((m) => ({ value: m, label: m }))}
            value={payMode}
            onChange={setPayMode}
          />
          <NBButton title="Record ✓" loading={busy} onPress={() => void payDue()} />
          <Pressable onPress={() => setPayOpen(false)} style={{ alignItems: 'center', padding: 6 }}>
            <Text style={{ fontFamily: F.bodyBlack, color: COLORS.muted }}>Cancel</Text>
          </Pressable>
        </View>
      </ModalSheet>
    </ScrollView>
    <SuccessCheckPop popKey={popKey} />
    </View>
  );
}

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 }}>
      <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.muted }}>{label}</Text>
      <Text style={{ fontFamily: bold ? F.black : F.bodyBlack, fontSize: 13, color: COLORS.black }}>{value}</Text>
    </View>
  );
}

