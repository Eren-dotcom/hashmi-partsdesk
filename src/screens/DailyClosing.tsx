// Daily closing — one premium card for the day: profit, billed, cash/UPI/
// card received, credit collected, new udhaar and total pending udhaar.
// Numbers come from the tested db.getEarnings; the day can be saved as a
// formal closing (today, owner) and shared as a PDF.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, F, NBButton, NBCard, NBInput, ScreenHeader, Skeleton, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { getEarnings, listClosings, listInvoices, saveDailyClosing, type EarningsResult } from '../db';
import {
  addExpense, closeDay, listClosingRecords, listExpenses, reopenDay, EXPENSE_CATEGORIES,
  type ClosingRecord,
} from '../dbBusiness';
import { can, denyReason } from '../roles';
import { reconcileCash, canReopenDay, closingTotalsText } from '../business';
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
  // Day-end drawer: counted cash, cash expenses and the lock/reopen state.
  const [openingFloat, setOpeningFloat] = useState('');
  const [countedCash, setCountedCash] = useState('');
  const [closeNote, setCloseNote] = useState('');
  const [expenses, setExpenses] = useState<Array<{ id: string; category: string; amount: number; mode: string; note: string; at: number }>>([]);
  const [expenseCat, setExpenseCat] = useState('Tea/Snacks');
  const [expenseAmt, setExpenseAmt] = useState('');
  const [records, setRecords] = useState<ClosingRecord[]>([]);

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
    const { key: k } = dayRange(offset);
    const [ex, recs] = await Promise.all([
      listExpenses(k).catch(() => []),
      listClosingRecords(30).catch(() => [] as ClosingRecord[]),
    ]);
    setExpenses(ex);
    setRecords(recs);
    const today = recs.find((r) => r.closingDate === k);
    if (today) {
      setOpeningFloat(today.openingFloat ? String(today.openingFloat) : '');
      setCountedCash(today.countedCash ? String(today.countedCash) : '');
      setCloseNote(today.closeNote || '');
    }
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

  const cashBox = useMemo(() => reconcileCash({
    openingFloat: Number(openingFloat) || 0,
    cashReceived: summary.cashReceived,
    expenses: expenses.reduce((a, e) => a + (e.mode === 'Cash' ? e.amount : 0), 0),
    countedCash: Number(countedCash) || 0,
  }), [openingFloat, summary.cashReceived, expenses, countedCash]);

  const todayRecord = useMemo(() => records.find((r) => r.closingDate === key) || null, [records, key]);
  const locked = !!(todayRecord && todayRecord.lockedAt);

  const saveClosing = useCallback(async () => {
    if (!store.isOwner) { store.toast('Owner only — staff can view the closing'); return; }
    if (!can(store.user?.role, 'closing.lock')) { store.toast(denyReason(store.user?.role, 'closing.lock')); return; }
    setBusy('save');
    try {
      const counted = Number(countedCash) || 0;
      if (!(counted > 0)) { store.toast('Enter the cash counted in the drawer'); return; }
      const { closing } = await closeDay({
        closingDate: key,
        openingFloat: Number(openingFloat) || 0,
        countedCash: counted,
        byMode: {
          Cash: summary.cashReceived, UPI: summary.upiReceived,
          Card: summary.cardReceived, Credit: summary.creditCollected,
        },
        refundsTotal: summary.returnsTotal,
        note: closeNote,
        lock: true,
        user: store.user?.name || 'Owner',
      });
      store.toast(`Closing locked for ${closing.closingDate} ✓`);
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
        ['Billed', inr(summary.salesTotal)],
        ['Profit (after cost)', inr(summary.profit)],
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
      contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 86 }}>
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
              backgroundColor: COLORS.black, borderRadius: 16, padding: 18, gap: 4,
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

            <NBCard style={{ gap: 8 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>DAY-END DRAWER</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}><NBInput label="Opening float ₹" value={openingFloat} onChangeText={setOpeningFloat} keyboardType="numeric" placeholder="0" /></View>
                <View style={{ flex: 1 }}><NBInput label="Cash counted ₹" value={countedCash} onChangeText={setCountedCash} keyboardType="numeric" placeholder="0" /></View>
              </View>
              <Row label="Cash received today" value={inr(cashBox.cashSales)} />
              <Row label="Cash expenses" value={`− ${inr(cashBox.expenses)}`} />
              <Row label="Expected in drawer" value={inr(cashBox.expectedCash)} bold />
              <Row label={cashBox.matches ? 'Drawer matches' : 'Difference'} value={inr(cashBox.difference)} tone={cashBox.matches ? 'ok' : 'warn'} />
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{cashBox.note}</Text>
            </NBCard>

            <NBCard style={{ gap: 8 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>CASH EXPENSES</Text>
              <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                {EXPENSE_CATEGORIES.map((c) => (
                  <Chip key={c} label={c} small selected={expenseCat === c} onPress={() => setExpenseCat(c)} />
                ))}
              </View>
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
                <View style={{ flex: 1 }}><NBInput label="Amount ₹" value={expenseAmt} onChangeText={setExpenseAmt} keyboardType="numeric" placeholder="0" /></View>
                <View style={{ width: 130 }}>
                  <NBButton title="Add" small variant="outline" onPress={async () => {
                    const amt = Number(expenseAmt) || 0;
                    if (amt <= 0) { store.toast('Enter an amount'); return; }
                    try {
                      await addExpense({ category: expenseCat, amount: amt, user: store.user?.name || 'owner' });
                      setExpenseAmt('');
                      await load();
                    } catch (e: any) { store.toast(e?.message || 'Could not save expense'); }
                  }} />
                </View>
              </View>
              {expenses.length === 0 ? (
                <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>No expenses recorded for {key}.</Text>
              ) : expenses.map((e) => (
                <View key={e.id} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                  <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black, flexShrink: 1 }} numberOfLines={1}>{e.category}</Text>
                  <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>{inr(e.amount)} · {e.mode}</Text>
                </View>
              ))}
            </NBCard>

            <NBInput label={cashBox.matches ? 'Note (optional)' : 'Note — explain the difference'} value={closeNote} onChangeText={setCloseNote} placeholder="e.g. ₹20 short, tea money not billed" />

            {locked ? (
              <NBCard style={{ gap: 8, backgroundColor: COLORS.limeSoft }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>
                  {key} is locked by {todayRecord?.lockedBy || 'owner'}
                </Text>
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                  Reopened {todayRecord?.reopenedCount || 0} time(s). {canReopenDay(todayRecord!).ok ? '' : canReopenDay(todayRecord!).reason}
                </Text>
                {can(store.user?.role, 'closing.reopen') ? (
                  <NBButton title="Reopen this day" small variant="outline" onPress={async () => {
                    const reason = (closeNote || '').trim();
                    if (!reason) { store.toast('Add a note saying why, then reopen'); return; }
                    try {
                      await reopenDay(key, store.user?.name || 'owner', reason);
                      store.toast(`${key} reopened`);
                      await load();
                    } catch (e: any) { store.toast(e?.message || 'Could not reopen'); }
                  }} />
                ) : (
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{denyReason(store.user?.role, 'closing.reopen')}</Text>
                )}
              </NBCard>
            ) : null}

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
      flex: 1, minWidth: 0, backgroundColor: COLORS.white, borderWidth: 1, borderColor: COLORS.borderSoft,
      borderRadius: 16, padding: 14, gap: 3,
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

function Row({ label, value, bold, tone }: { label: string; value: string; bold?: boolean; tone?: 'ok' | 'warn' }) {
  const color = tone === 'warn' ? COLORS.black : COLORS.black;
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
      <Text style={{ fontFamily: bold ? F.bodyBlack : F.body, fontSize: 12, color: COLORS.muted, flexShrink: 1 }} numberOfLines={1}>{label}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {tone ? <Sticker text={tone === 'ok' ? 'OK' : 'CHECK'} variant={tone === 'ok' ? 'lime' : 'red'} /> : null}
        <Text style={{ fontFamily: bold ? F.black : F.bodyBold, fontSize: bold ? 15 : 12, color }} numberOfLines={1}>{value}</Text>
      </View>
    </View>
  );
}
