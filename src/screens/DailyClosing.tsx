// Daily closing — one premium card for the day: profit, billed, cash/UPI/
// card received, credit collected, new udhaar and total pending udhaar.
// Numbers come from the tested db.getEarnings; the day can be saved as a
// formal closing (today, owner) and shared as a PDF.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, F, NBButton, NBCard, ScreenHeader, Skeleton, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { getEarnings, listClosings, listInvoices, saveDailyClosing, type EarningsResult } from '../db';
import { buildDailyClosingText, type DailyClosingSummary } from '../features';
import { printHtmlToPdf, shareFile, simpleTableHtml } from '../services';
import { inr, num } from '../format';
import type { DailyClosing } from '../types';

const DAY_MS = 86400000;
function dateKeyOf(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function dayRange(offsetDays: number): { from: number; to: number; key: string } {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const fromDate = new Date(start.getTime() + offsetDays * DAY_MS);
  return { from: fromDate.getTime(), to: fromDate.getTime() + DAY_MS - 1, key: dateKeyOf(fromDate) };
}

export function DailyClosingScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<EarningsResult | null>(null);
  const [udhaarToday, setUdhaarToday] = useState(0);
  const [closings, setClosings] = useState<DailyClosing[]>([]);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    const { from, to } = dayRange(offset);
    const [e, invs, saved] = await Promise.all([
      getEarnings(from, to).catch(() => null),
      listInvoices('', 300).catch(() => []),
      listClosings(7).catch(() => [] as DailyClosing[]),
    ]);
    setData(e);
    setClosings(saved);
    let ud = 0;
    for (const inv of invs) {
      if (inv.createdAt >= from && inv.createdAt <= to && inv.paymentMode === 'Credit') {
        ud += Math.max(0, inv.total - inv.paidAmount);
      }
    }
    setUdhaarToday(Math.round(ud * 100) / 100);
  }, [offset]);

  useEffect(() => { void load(); }, [load, store.version]);

  const { key } = dayRange(offset);
  const summary: DailyClosingSummary = useMemo(() => ({
    salesTotal: data?.totalBilled || 0,
    profit: data?.netEarning || 0,
    cashReceived: data?.collectedByMode.Cash || 0,
    upiReceived: data?.collectedByMode.UPI || 0,
    cardReceived: data?.collectedByMode.Card || 0,
    creditCollected: data?.collectedByMode.Credit || 0,
    udhaarToday,
    returnsTotal: data?.returnsTotal || 0,
    invoiceCount: data?.invoiceCount || 0,
  }), [data, udhaarToday]);

  const saveClosing = useCallback(async () => {
    if (!store.isOwner) { store.toast('Owner only — staff can view the closing'); return; }
    setBusy('save');
    try {
      const c = await saveDailyClosing(store.user?.name || 'Owner');
      store.toast(`Closing saved for ${c.closingDate} ✓`);
      store.bump();
      await load();
    } catch (e: any) {
      store.toast(e?.message || 'Could not save closing');
    } finally { setBusy(''); }
  }, [load, store]);

  const sharePdf = useCallback(async () => {
    setBusy('pdf');
    try {
      const shop = store.settings?.shopName || '';
      const rows: string[][] = [
        ['Billed (incl. GST)', inr(summary.salesTotal)],
        ['Profit (ex-GST, after cost)', inr(summary.profit)],
        ['Cash received', inr(summary.cashReceived)],
        ['UPI received', inr(summary.upiReceived)],
        ['Card received', inr(summary.cardReceived)],
        ['Credit collected', inr(summary.creditCollected)],
        ['New udhaar today', inr(summary.udhaarToday)],
        ['Total pending udhaar', inr(data?.pendingUdhaar || 0)],
        ['Returns', inr(summary.returnsTotal)],
        ['Bills', String(summary.invoiceCount)],
      ];
      const html = simpleTableHtml(
        `Daily Closing — ${key}`,
        `${shop ? `${shop} · ` : ''}${buildDailyClosingText(key, summary, shop).split('\n')[0]}`,
        ['Item', 'Amount'],
        rows,
      );
      const uri = await printHtmlToPdf(html);
      const ok = await shareFile(uri, `Daily closing ${key}`, 'application/pdf');
      if (!ok) store.toast('No app available to share the PDF — closing numbers are on screen');
    } catch (e: any) {
      store.toast(e?.message || 'PDF failed — the numbers above are still there');
    } finally { setBusy(''); }
  }, [key, summary, data, store]);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }}
      contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: 140 }}>
      <ScreenHeader title="Daily Closing" subtitle={`Profit · cash · UPI · udhaar — ${key}`} onBack={store.goBack} badge={<Sticker text={offset === 0 ? 'TODAY' : key} variant="lime" />} />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Chip label="‹ Prev day" small onPress={() => setOffset((o) => o - 1)} />
          <Chip label="Today" small selected={offset === 0} onPress={() => setOffset(0)} />
          <Chip label="Next day ›" small selected={false} onPress={() => setOffset((o) => Math.min(0, o + 1))} />
        </View>

        {!data ? (
          <View style={{ gap: 10 }}><Skeleton height={120} /><Skeleton height={104} /><Skeleton height={104} /></View>
        ) : (
          <>
            <View style={{
              backgroundColor: COLORS.black, borderRadius: 24, padding: 18, gap: 4,
              shadowColor: COLORS.black, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.18, shadowRadius: 10, elevation: 3,
            }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.lime, letterSpacing: 1 }}>
                PROFIT TODAY{offset !== 0 ? ` · ${key}` : ''}
              </Text>
              <Text style={{ fontFamily: F.black, fontSize: 34, color: COLORS.white }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>
                {inr(summary.profit)}
              </Text>
              <Text style={{ fontFamily: F.body, fontSize: 12, color: '#C9C9C2' }}>
                Billed {inr(summary.salesTotal)} · {num(summary.invoiceCount)} bill{summary.invoiceCount === 1 ? '' : 's'} · returns {inr(summary.returnsTotal)}
              </Text>
            </View>

            <View style={{ flexDirection: 'row', gap: 10 }}>
              <MiniStat label="Cash received" value={inr(summary.cashReceived)} />
              <MiniStat label="UPI received" value={inr(summary.upiReceived)} />
            </View>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <MiniStat label="Card received" value={inr(summary.cardReceived)} />
              <MiniStat label="Credit collected" value={inr(summary.creditCollected)} />
            </View>

            <NBCard style={{ gap: 6, backgroundColor: COLORS.limeSoft }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black, flexShrink: 1 }}>New udhaar today</Text>
                <Text style={{ fontFamily: F.black, fontSize: 17, color: COLORS.black }} numberOfLines={1}>{inr(summary.udhaarToday)}</Text>
              </View>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black, flexShrink: 1 }}>Total pending udhaar</Text>
                <Text style={{ fontFamily: F.black, fontSize: 17, color: COLORS.black }} numberOfLines={1}>{inr(data.pendingUdhaar)}</Text>
              </View>
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                Credit sales today that were not paid at billing, and everything still to collect in khata.
              </Text>
            </NBCard>

            {offset === 0 ? (
              <NBButton title={busy === 'save' ? 'Saving closing…' : '💾 Save today’s closing'} variant="black" loading={busy === 'save'} onPress={() => void saveClosing()} />
            ) : (
              <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, textAlign: 'center' }}>
                Viewing {key} — formal closings are saved for today from this screen.
              </Text>
            )}
            <NBButton title={busy === 'pdf' ? 'Making PDF…' : '📄 Share closing as PDF'} variant="lime" loading={busy === 'pdf'} onPress={() => void sharePdf()} />

            {closings.length ? (
              <NBCard style={{ gap: 6 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>RECENT SAVED CLOSINGS</Text>
                {closings.map((c) => (
                  <View key={c.id} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8, paddingVertical: 3 }}>
                    <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black, flexShrink: 1 }}>{c.closingDate}</Text>
                    <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }} numberOfLines={1}>
                      billed {inr(c.salesTotal)} · collected {inr(c.collected)}
                    </Text>
                  </View>
                ))}
              </NBCard>
            ) : null}
          </>
        )}
      </View>
    </ScrollView>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <View style={{
      flex: 1, minWidth: 0, backgroundColor: COLORS.white, borderWidth: 1.5, borderColor: COLORS.borderSoft,
      borderRadius: 20, padding: 14, gap: 3,
      shadowColor: COLORS.black, shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.08, shadowRadius: 8, elevation: 2,
    }}>
      <Text style={{ fontFamily: F.bodyBlack, fontSize: 10, color: COLORS.muted, letterSpacing: 0.8 }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
        {label.toUpperCase()}
      </Text>
      <Text style={{ fontFamily: F.black, fontSize: 20, color: COLORS.black }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>
        {value}
      </Text>
    </View>
  );
}
