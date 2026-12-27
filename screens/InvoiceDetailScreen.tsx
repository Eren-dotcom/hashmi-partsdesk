import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, Share, Linking, Platform, BackHandler } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, radius, spacing } from '../lib/theme';
import { amountInWords, formatINR } from '../lib/utils';
import { buildInvoiceHtml, buildUpiUri, makeQrDataUrl, shareHtmlPdf } from '../lib/pdf';
import { Badge, Card, GradientButton, Input, OutlineButton } from '../components/ui';
import { Invoice, InvoiceItem } from '../lib/types';

export default function InvoiceDetailScreen() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const id = route.params?.id as number;
  const { repo, settings, showToast, refreshStats, tr } = useApp();
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [items, setItems] = useState<InvoiceItem[]>([]);
  const [payAmt, setPayAmt] = useState('');

  const goBackToInvoices = () => {
    nav.reset({
      index: 0,
      routes: [{ name: 'MainTabs', params: { screen: 'Invoices' } }],
    });
  };

  const load = useCallback(async () => {
    const data = await repo.getInvoice(id);
    if (data) {
      setInvoice(data.invoice);
      setItems(data.items);
      setPayAmt(String(data.invoice.paid_amount));
    }
  }, [id, repo]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      goBackToInvoices();
      return true;
    });
    return () => sub.remove();
  }, []);

  if (!invoice || !settings) {
    return <SafeAreaView style={styles.safe}><Text style={{ color: colors.text, padding: 20 }}>Loading…</Text></SafeAreaView>;
  }

  const due = Math.max(0, invoice.grand_total - invoice.paid_amount);

  const sharePdf = async () => {
    let upiQr = '';
    if (settings.upi_id && due > 0) {
      const uri = buildUpiUri(settings.upi_id, settings.shop_name, due, invoice.invoice_no);
      upiQr = await makeQrDataUrl(uri);
    }
    const html = buildInvoiceHtml({ shop: settings, invoice, items, upiQrDataUrl: upiQr });
    await shareHtmlPdf(html, invoice.invoice_no);
  };

  const whatsapp = async () => {
    const phone = (invoice.customer_phone || '').replace(/\D/g, '');
    const msg = encodeURIComponent(
      `*${settings.shop_name}*\nInvoice ${invoice.invoice_no}\nAmount: ${formatINR(invoice.grand_total, 2)}\nPaid: ${formatINR(invoice.paid_amount, 2)}\nDue: ${formatINR(due, 2)}\nStatus: ${invoice.payment_status}\n${settings.upi_id ? `UPI: ${settings.upi_id}` : ''}`
    );
    const url = phone ? `https://wa.me/91${phone}?text=${msg}` : `https://wa.me/?text=${msg}`;
    try {
      await Linking.openURL(url);
    } catch {
      try {
        await Share.share({ message: decodeURIComponent(msg) });
      } catch {
        showToast('Unable to open WhatsApp', 'error');
      }
    }
  };

  const updatePay = async () => {
    await repo.updateInvoicePayment(invoice.id, Number(payAmt) || 0, invoice.payment_method);
    await refreshStats();
    showToast('Payment updated', 'success');
    await load();
  };

  return (
    <SafeAreaView style={styles.safe} edges={['bottom']}>
      <View style={[styles.header, { paddingTop: Math.max(insets.top, 12) }]}>
        <Pressable onPress={goBackToInvoices} hitSlop={10}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>{invoice.invoice_no}</Text>
        <Badge
          text={invoice.payment_status}
          color={invoice.payment_status === 'Paid' ? colors.green : invoice.payment_status === 'Partial' ? colors.warning : colors.red}
        />
      </View>

      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: 40 }}>
        <View style={styles.cream}>
          <Text style={styles.shop}>{settings.shop_name}</Text>
          <Text style={styles.muted}>{settings.address || '—'}</Text>
          <Text style={styles.muted}>{settings.phone} {settings.gstin ? `· ${settings.gstin}` : ''}</Text>
          <View style={{ height: 12 }} />
          <Text style={styles.billTo}>Bill To</Text>
          <Text style={styles.cust}>{invoice.customer_name}</Text>
          <Text style={styles.muted}>{invoice.customer_phone} {invoice.customer_gstin}</Text>
          <Text style={[styles.muted, { marginTop: 8 }]}>{new Date(invoice.created_at).toLocaleString('en-IN')}</Text>
        </View>

        {items.map((it, i) => (
          <Card key={it.id} style={{ marginBottom: 8 }}>
            <Text style={{ color: colors.text, fontWeight: '800' }}>{i + 1}. {it.name}</Text>
            <Text style={{ color: colors.textMuted, fontSize: 12 }}>{it.qty} × {formatINR(it.rate)} · GST {it.gst_percent}%</Text>
            <Text style={{ color: colors.amber, fontWeight: '800', textAlign: 'right' }}>{formatINR(it.amount, 2)}</Text>
          </Card>
        ))}

        <Card>
          <Row label="Subtotal" value={formatINR(invoice.subtotal, 2)} />
          <Row label="Discount" value={formatINR(invoice.discount, 2)} />
          {invoice.is_interstate ? (
            <Row label="IGST" value={formatINR(invoice.igst, 2)} />
          ) : (
            <>
              <Row label="CGST" value={formatINR(invoice.cgst, 2)} />
              <Row label="SGST" value={formatINR(invoice.sgst, 2)} />
            </>
          )}
          <Row label="Grand Total" value={formatINR(invoice.grand_total, 2)} bold />
          <Row label="Paid" value={formatINR(invoice.paid_amount, 2)} />
          <Row label="Due" value={formatINR(due, 2)} />
          <Text style={{ color: colors.textMuted, fontSize: 11, fontStyle: 'italic', marginTop: 8 }}>
            {amountInWords(invoice.grand_total)}
          </Text>
        </Card>

        {settings.upi_id ? (
          <Card style={{ marginTop: 10 }}>
            <Text style={{ color: colors.textSecondary }}>UPI ID</Text>
            <Text style={{ color: colors.amber, fontWeight: '800', fontSize: 16 }}>{settings.upi_id}</Text>
            <Text style={{ color: colors.textMuted, marginTop: 4 }}>Pay {formatINR(due, 2)} via UPI QR on PDF</Text>
          </Card>
        ) : null}

        <Input label="Update paid amount" value={payAmt} onChangeText={setPayAmt} keyboardType="decimal-pad" />
        <OutlineButton title="Update payment (khata sync)" onPress={updatePay} icon="cash-outline" />

        <View style={{ height: 12 }} />
        <GradientButton title={tr('sharePdf')} icon="share-outline" onPress={sharePdf} />
        <OutlineButton title="WhatsApp invoice" icon="logo-whatsapp" color={colors.green} onPress={whatsapp} style={{ marginTop: 10 }} />
        <OutlineButton
          title="Record return"
          icon="return-down-back"
          onPress={() => nav.navigate('Returns', { invoiceId: invoice.id, customerId: invoice.customer_id })}
          style={{ marginTop: 10 }}
        />
      </ScrollView>
    </SafeAreaView>
  );
}

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 4 }}>
      <Text style={{ color: colors.textSecondary, fontWeight: bold ? '800' : '400' }}>{label}</Text>
      <Text style={{ color: bold ? colors.amber : colors.text, fontWeight: bold ? '900' : '600' }}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: 14, paddingBottom: 10 },
  title: { color: colors.text, fontSize: 16, fontWeight: '800' },
  cream: { backgroundColor: colors.cream, borderRadius: radius.lg, padding: 16, marginBottom: 14 },
  shop: { color: colors.orange, fontWeight: '900', fontSize: 20 },
  muted: { color: colors.creamMuted, fontSize: 12, marginTop: 2 },
  billTo: { color: colors.creamMuted, fontSize: 11, fontWeight: '700', letterSpacing: 1 },
  cust: { color: colors.creamText, fontWeight: '800', fontSize: 16 },
});
