// Earnings (OWNER ONLY) — sales, net profit, collected, GST separate, charts,
// top categories/parts, PDF/CSV export, daily closing. Staff never reach here.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { F, NBButton, NBCard, NBInput, ScreenHeader, Segmented, Skeleton, StatTile, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { getEarnings, listClosings, saveDailyClosing, type EarningsResult } from '../db';
import type { DailyClosing } from '../types';
import { dateFmt, inr, num, pctChange, rangeFor, rowsToCsv, todayKey } from '../format';
import { esc, printHtmlToPdf, shareFile, writeExportFile } from '../services';

type Preset = 'today' | 'yesterday' | 'last7' | 'lastMonth' | 'month' | 'year' | 'custom';

export function EarningsScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const isOwner = store.isOwner;
  const [preset, setPreset] = useState<Preset>('today');
  const [fromKey, setFromKey] = useState(todayKey());
  const [toKeyStr, setToKeyStr] = useState(todayKey());
  const [data, setData] = useState<EarningsResult | null>(null);
  const [todayData, setTodayData] = useState<EarningsResult | null>(null);
  const [closings, setClosings] = useState<DailyClosing[]>([]);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    if (!isOwner) return;
    try {
      const r = rangeFor(preset, fromKey, toKeyStr);
      const [e, t, c] = await Promise.all([
        getEarnings(r.from, r.to),
        getEarnings(...Object.values(rangeFor('today')) as [number, number]),
        listClosings(14),
      ]);
      setData(e);
      setTodayData(t);
      setClosings(c);
    } catch (err:any) {
      store.toast(`Could not load earnings — ${err?.message || 'pull to retry'}`);
    } finally {
      setLoaded(true);
    }
  }, [isOwner, preset, fromKey, toKeyStr, store]);

  useEffect(() => { void load(); }, [load, store.version]);

  const prevChange = useMemo(() => {
    if (!data) return null;
    return pctChange(data.salesGross, data.prevSalesGross);
  }, [data]);

  const rangeLabel = useMemo(() => {
    const r = rangeFor(preset, fromKey, toKeyStr);
    return `${dateFmt(r.from)} → ${dateFmt(r.to)}`;
  }, [preset, fromKey, toKeyStr]);

  const closeDay = useCallback(async () => {
    setBusy(true);
    try {
      const c = await saveDailyClosing(store.user?.name || 'Owner');
      store.bump();
      store.toast(`Day closed · ${c.closingDate} · collected ${inr(c.collected)}`);
      await load();
    } catch (e:any) {
      store.toast(e?.message || 'Closing failed');
    } finally { setBusy(false); }
  }, [store, load]);

  const exportPdf = useCallback(async () => {
    if (!data) return;
    setBusy(true);
    try {
      const rows: string[][] = [
        ['Total billed (incl. GST)', inr(data.totalBilled)],
        ['Sales (ex-GST)', inr(data.salesGross)],
        ['Discount given', inr(data.discount)],
        ['GST collected (separate)', inr(data.gstCollected)],
        ['Net earning (profit)', inr(data.netEarning)],
        ['Collected in period', inr(data.collected)],
        ['Pending udhaar (now)', inr(data.pendingUdhaar)],
        ['Returns in period', inr(data.returnsTotal)],
        ['Invoices', String(data.invoiceCount)],
        ['Average bill', inr(data.avgBill)],
        ['Collected — Cash', inr(data.collectedByMode.Cash)],
        ['Collected — UPI', inr(data.collectedByMode.UPI)],
        ['Collected — Card', inr(data.collectedByMode.Card)],
        ['Credit billed (udhaar)', inr(data.collectedByMode.Credit)],
        ['Dead stock parts (90d+)', String(data.deadStock.length)],
        ['Dead stock cost value', inr(data.deadStock.reduce((s, d) => s + d.costValue, 0))],
      ];
      const body = rows.map(([a, b]) => `<tr><td>${esc(a)}</td><td><b>${esc(b)}</b></td></tr>`).join('');
      const topRows = data.topParts.map((p) => [p.name, p.sku, String(p.qty), inr(p.revenue), inr(p.profit)]);
      const html = `<!doctype html><html><head><meta charset="utf-8"/><style>
        *{font-family:Arial,sans-serif;color:#0A0A0A} body{margin:24px}
        .head{border:3px solid #0A0A0A;background:#C8FF00;padding:14px} h1{margin:0;font-size:24px}
        table{width:100%;border-collapse:collapse;margin-top:14px;font-size:12px}
        th,td{border:2px solid #0A0A0A;padding:6px 8px;text-align:left} th{background:#7B2FFF;color:#fff}
        </style></head><body>
        <div class="head"><h1>HASHMI — EARNINGS REPORT</h1><div>${esc(rangeLabel)} · generated ${dateFmt(Date.now())}</div></div>
        <table><tr><th>Measure</th><th>Amount</th></tr>${body}</table>
        <h3>Top parts</h3>
        <table><tr><th>Part</th><th>SKU</th><th>Qty</th><th>Revenue</th><th>Profit</th></tr>
        ${topRows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}
        </table></body></html>`;
      const uri = await printHtmlToPdf(html);
      const ok = await shareFile(uri, 'Hashmi earnings report', 'application/pdf');
      if (!ok) store.toast('Sharing unavailable on this device');
    } catch (e:any) {
      store.toast(e?.message || 'PDF failed');
    } finally { setBusy(false); }
  }, [data, rangeLabel, store]);

  const exportCsv = useCallback(async () => {
    if (!data) return;
    setBusy(true);
    try {
      const csv = rowsToCsv(
        ['measure', 'value'],
        [
          ['period', rangeLabel],
          ['total_billed_incl_gst', data.totalBilled],
          ['sales_ex_gst', data.salesGross],
          ['discount', data.discount],
          ['gst_collected', data.gstCollected],
          ['net_earning', data.netEarning],
          ['collected', data.collected],
          ['pending_udhaar_now', data.pendingUdhaar],
          ['returns', data.returnsTotal],
          ['invoices', data.invoiceCount],
          ['average_bill', data.avgBill],
          ['collected_cash', data.collectedByMode.Cash],
          ['collected_upi', data.collectedByMode.UPI],
          ['collected_card', data.collectedByMode.Card],
          ['credit_billed', data.collectedByMode.Credit],
          ['dead_stock_parts', data.deadStock.length],
          ['dead_stock_cost_value', data.deadStock.reduce((s, d) => s + d.costValue, 0)],
          ...data.deadStock.map((d) => [`dead_stock:${d.name} (${d.sku}) qty=${d.qty}${d.unit}`, d.costValue] as [string, string | number]),
          ...data.topParts.map((p) => [`part:${p.name} (${p.sku}) qty=${p.qty} revenue=${p.revenue}`, p.profit] as [string, string | number]),
        ],
      );
      const uri = await writeExportFile(`hashmi-earnings-${todayKey()}.csv`, csv);
      const ok = await shareFile(uri, 'Hashmi earnings CSV', 'text/csv');
      if (!ok) store.toast('Sharing unavailable on this device');
    } catch (e:any) {
      store.toast(e?.message || 'CSV failed');
    } finally { setBusy(false); }
  }, [data, rangeLabel, store]);

  if (!isOwner) {
    return (
      <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 10 }}>
        <ScreenHeader title="Earnings" onBack={store.goBack} />
        <View style={{ paddingHorizontal: 16, alignItems: 'center', gap: 12, paddingTop: 30 }}>
          <Sticker text="OWNER ONLY" variant="black" />
          <Text style={{ fontFamily: F.black, fontSize: 22, color: COLORS.black, textAlign: 'center' }}>Earnings are locked for staff</Text>
          <Text style={{ fontFamily: F.body, fontSize: 13, color: COLORS.muted, textAlign: 'center' }}>
            Sales profit, purchase prices and collections are visible only in Owner view. Switch views below — the app itself has no PIN lock.
          </Text>
          <NBButton title="Switch to Owner view ✓" variant="lime" onPress={() => { store.switchToOwner(); store.toast('Owner view ✓'); }} />
        </View>
      </ScrollView>
    );
  }

  const maxDaily = Math.max(1, ...(data?.daily.map((d) => d.sales) || [1]));
  const maxCat = Math.max(1, ...(data?.byCategory.map((c) => c.revenue) || [1]));

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: 120 }}>
      <ScreenHeader title="Earnings" subtitle={rangeLabel} onBack={store.goBack} badge={<Sticker text="OWNER" variant="black" />} />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <Segmented
          options={[
            { value: 'today', label: 'Today' },
            { value: 'yesterday', label: 'Yesterday' },
            { value: 'last7', label: 'Last 7d' },
            { value: 'lastMonth', label: 'Last month' },
            { value: 'month', label: 'Month' },
            { value: 'year', label: 'Year' },
            { value: 'custom', label: 'Custom' },
          ]}
          value={preset}
          onChange={setPreset}
        />
        {preset === 'custom' ? (
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}><NBInput label="From (YYYY-MM-DD)" value={fromKey} onChangeText={setFromKey} placeholder="2026-12-01" /></View>
            <View style={{ flex: 1 }}><NBInput label="To (YYYY-MM-DD)" value={toKeyStr} onChangeText={setToKeyStr} placeholder="2026-12-31" /></View>
          </View>
        ) : null}

        {!loaded || !data ? (
          <View style={{ gap: 10 }}><Skeleton height={96} /><Skeleton height={96} /><Skeleton height={150} /></View>
        ) : (
          <>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <StatTile label="Total Billed" value={inr(data.totalBilled)} sub={`${num(data.invoiceCount)} invoices`} bg={COLORS.black} fg={COLORS.lime} />
              <StatTile label="Net Earning" value={inr(data.netEarning)} sub="profit after discount + returns" bg={COLORS.lime} fg={COLORS.black} />
            </View>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <StatTile label="Collected" value={inr(data.collected)} sub="cash/UPI/Card received" bg={COLORS.purple} fg={COLORS.white} />
              <StatTile label="Pending Udhaar" value={inr(data.pendingUdhaar)} sub="due right now (all time)" bg={COLORS.white} fg={COLORS.black} />
            </View>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <StatTile label="GST Collected" value={inr(data.gstCollected)} sub="shown separate — not profit" bg={COLORS.white} fg={COLORS.black} />
              <StatTile label="Average Bill" value={inr(data.avgBill)} sub={prevChange === null ? 'no previous period' : `${prevChange >= 0 ? '▲' : '▼'} ${Math.abs(prevChange).toFixed(1)}% vs previous`} bg={COLORS.lime} fg={COLORS.black} />
            </View>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <StatTile label="Sales (ex-GST)" value={inr(data.salesGross)} sub={`discount given ${inr(data.discount)}`} bg={COLORS.white} fg={COLORS.black} />
              <StatTile label="Returns" value={inr(data.returnsTotal)} sub="refunds in period" bg={COLORS.white} fg={COLORS.red} />
            </View>

            <NBCard>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>COLLECTED BY MODE (THIS PERIOD)</Text>
              {(['Cash', 'UPI', 'Card', 'Credit'] as const).map((m) => {
                const amt = data.collectedByMode[m];
                const pct = data.collected > 0 ? Math.round((amt / data.collected) * 100) : 0;
                return (
                  <View key={m} style={{ marginTop: 8 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>{m === 'Credit' ? 'Credit (udhaar given)' : m}</Text>
                      <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>{inr(amt)} · {pct}%</Text>
                    </View>
                    <View style={{ height: 12, borderWidth: 2.5, borderColor: COLORS.black, borderRadius: 6, backgroundColor: COLORS.white, marginTop: 3, overflow: 'hidden' }}>
                      <View style={{ height: '100%', width: `${pct}%`, backgroundColor: m === 'Cash' ? COLORS.lime : m === 'UPI' ? COLORS.purple : m === 'Card' ? COLORS.black : COLORS.red }} />
                    </View>
                  </View>
                );
              })}
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, marginTop: 6 }}>
                Cash in hand now ≈ cash collected today (see Daily Closing below). Credit here is money billed on udhaar, not cash received.
              </Text>
            </NBCard>

            <NBCard style={{ backgroundColor: COLORS.limeSoft, gap: 6 }}>
              <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>Daily Closing card</Text>
              <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
                Profit, cash, UPI, card, credit collected and new udhaar for one day — with PDF share.
              </Text>
              <NBButton title="Open Daily Closing →" variant="black" onPress={() => store.navigate('DailyClosing', {})} />
            </NBCard>

            <NBCard>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>DAILY SALES</Text>
              </View>
              {data.invoiceCount === 0 ? (
                <Text style={{ fontFamily: F.body, color: COLORS.muted, paddingVertical: 12 }}>
                  ₹0 for this period so far. Charts appear automatically after real bills — never with demo numbers.
                </Text>
              ) : (
                <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 4, height: 130, marginTop: 10 }}>
                  {data.daily.map((d) => (
                    <View key={d.dateKey} style={{ flex: 1, alignItems: 'center', gap: 4 }}>
                      <Text style={{ fontFamily: F.bodyBlack, fontSize: 8, color: COLORS.muted }}>{d.sales > 0 ? `₹${Math.round(d.sales / 1000)}k` : ''}</Text>
                      <View style={{
                        width: '70%', height: Math.max(4, Math.round((d.sales / maxDaily) * 86)),
                        backgroundColor: d.sales > 0 ? COLORS.purple : COLORS.borderSoft,
                        borderWidth: 2, borderColor: COLORS.black, borderRadius: 5,
                      }} />
                      <Text style={{ fontFamily: F.bodyBold, fontSize: 8, color: COLORS.muted }}>{d.label.split(' ')[0]}</Text>
                    </View>
                  ))}
                </View>
              )}
            </NBCard>

            <NBCard>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>TOP CATEGORIES</Text>
              {data.byCategory.length === 0 ? (
                <Text style={{ fontFamily: F.body, color: COLORS.muted, paddingVertical: 8 }}>No category sales in this period.</Text>
              ) : data.byCategory.map((c) => (
                <View key={c.name} style={{ marginTop: 8 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                    <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>{c.name}</Text>
                    <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted }}>{c.qty} pcs · profit {inr(c.profit)}</Text>
                  </View>
                  <View style={{ height: 14, borderWidth: 2.5, borderColor: COLORS.black, borderRadius: 7, backgroundColor: COLORS.white, marginTop: 4, overflow: 'hidden' }}>
                    <View style={{ height: '100%', width: `${Math.max(3, Math.round((c.revenue / maxCat) * 100))}%`, backgroundColor: COLORS.lime }} />
                  </View>
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{inr(c.revenue)} revenue</Text>
                </View>
              ))}
            </NBCard>

            <NBCard>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>TOP PARTS</Text>
              {data.topParts.length === 0 ? (
                <Text style={{ fontFamily: F.body, color: COLORS.muted, paddingVertical: 8 }}>No parts sold in this period.</Text>
              ) : data.topParts.map((p, i) => (
                <View key={`${p.sku}-${i}`} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8, paddingVertical: 6, borderBottomWidth: i < data.topParts.length - 1 ? 2 : 0, borderBottomColor: COLORS.borderSoft }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }} numberOfLines={1}>{p.name}</Text>
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{p.sku} · {p.qty} sold</Text>
                  </View>
                  <View style={{ alignItems: 'flex-end' }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>{inr(p.revenue)}</Text>
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.purple }}>profit {inr(p.profit)}</Text>
                  </View>
                </View>
              ))}
            </NBCard>

            <NBCard>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>DEAD STOCK · NO MOVEMENT 90+ DAYS</Text>
                <Sticker text={data.deadStock.length ? `${data.deadStock.length} PARTS` : 'CLEAN'} variant={data.deadStock.length ? 'black' : 'lime'} />
              </View>
              {data.deadStock.length === 0 ? (
                <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, marginTop: 6 }}>
                  Nothing has sat still for 90 days. Dead stock appears here with its cost value locked in the rack.
                </Text>
              ) : data.deadStock.map((d) => (
                <View key={d.itemId} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8, paddingVertical: 6, borderBottomWidth: 1.5, borderBottomColor: COLORS.borderSoft }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }} numberOfLines={1}>{d.name}</Text>
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                      {d.sku} · last moved {dateFmt(d.lastMovementAt)}
                    </Text>
                  </View>
                  <View style={{ alignItems: 'flex-end' }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.red }}>{d.qty} {d.unit}</Text>
                    <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>cost {inr(d.costValue)}</Text>
                  </View>
                </View>
              ))}
              {data.deadStock.length ? (
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, marginTop: 6 }}>
                  Top {data.deadStock.length} by cost value. Discount, bundle or return these to the supplier to free up cash.
                </Text>
              ) : null}
            </NBCard>

            <View style={{ flexDirection: 'row', gap: 10 }}>
              <NBButton title="📄 PDF report" loading={busy} onPress={() => void exportPdf()} style={{ flex: 1 }} />
              <NBButton title="CSV export" variant="black" onPress={() => void exportCsv()} textStyle={{ color: COLORS.lime }} style={{ flex: 1 }} />
            </View>
          </>
        )}

        {/* Daily closing */}
        <NBCard style={{ backgroundColor: COLORS.black }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.lime }}>DAILY CLOSING · TODAY</Text>
          {todayData ? (
            <View style={{ marginTop: 8, gap: 2 }}>
              <CloseRow label="Today's sales" value={inr(todayData.totalBilled)} />
              <CloseRow label="Collected today" value={inr(todayData.collected)} />
              <CloseRow label="Cash today" value={inr(todayData.collectedByMode.Cash)} />
              <CloseRow label="UPI today" value={inr(todayData.collectedByMode.UPI)} />
              <CloseRow label="Card today" value={inr(todayData.collectedByMode.Card)} />
              <CloseRow label="Udhaar given today" value={inr(todayData.collectedByMode.Credit)} />
              <CloseRow label="Pending udhaar (now)" value={inr(todayData.pendingUdhaar)} />
              <CloseRow label="Cash-box expected (collected)" value={inr(todayData.collected)} />
              <CloseRow label="Bills today" value={String(todayData.invoiceCount)} />
            </View>
          ) : (
            <View style={{ marginTop: 8, gap: 8 }}><Skeleton height={52} /><Skeleton height={52} /></View>
          )}
          <NBButton title="✔ Close day & save" loading={busy} onPress={() => void closeDay()} style={{ marginTop: 12 }} />
        </NBCard>

        {closings.length ? (
          <NBCard>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>PAST CLOSINGS</Text>
            {closings.map((c) => (
              <View key={c.id} style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 5, borderBottomWidth: 1.5, borderBottomColor: COLORS.borderSoft }}>
                <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>{c.closingDate}</Text>
                <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
                  sales {inr(c.salesTotal)} · collected {inr(c.collected)} · {c.invoicesCount} bills
                </Text>
              </View>
            ))}
          </NBCard>
        ) : null}
        <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted, textAlign: 'center' }}>
          Profit = selling − purchase − discount share − refunds (+ restocked cost). GST is always reported separately, never as profit.
        </Text>
      </View>
    </ScrollView>
  );
}

function CloseRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3 }}>
      <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.white }}>{label}</Text>
      <Text style={{ fontFamily: F.black, fontSize: 13, color: COLORS.lime }}>{value}</Text>
    </View>
  );
}
