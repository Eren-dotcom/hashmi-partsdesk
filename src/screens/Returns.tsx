// Returns / Exchange / Warranty — refund math, optional restock, replacement.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Chip, EmptyState, F, ItemPhoto, NBButton, NBCard, NBInput, QtyStepper, ScreenHeader, Segmented, Skeleton, Sticker,
} from '../components';
import { COLORS, RETURN_TYPES } from '../constants';
import { useStore } from '../store';
import {
  createReturn, getInvoice, getInvoiceLines, getItem, getItemByCode, listInvoices,
  listReturns, searchItemsSimple,
} from '../db';
import { dateFmt, inr, parseMoney } from '../format';
import type { Invoice, InvoiceLine, Item, ReturnRecord } from '../types';

export function ReturnsScreen({ params }: { params: Record<string, any> }) {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [lines, setLines] = useState<InvoiceLine[]>([]);
  const [selectedLineId, setSelectedLineId] = useState('');
  const [item, setItem] = useState<Item | null>(null);
  const [qty, setQty] = useState(1);
  const [type, setType] = useState('Sales Return');
  const [reason, setReason] = useState('');
  const [refundStr, setRefundStr] = useState('');
  const [restock, setRestock] = useState(true);
  const [replacement, setReplacement] = useState<Item | null>(null);
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<Item[]>([]);
  const [history, setHistory] = useState<ReturnRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    const [invs, rets] = await Promise.all([listInvoices('', 30), listReturns(30)]);
    setInvoices(invs);
    setHistory(rets);
    setLoaded(true);
    if (params.invoiceId) {
      const inv = await getInvoice(params.invoiceId);
      if (inv) {
        setInvoice(inv);
        setLines(await getInvoiceLines(inv.id));
      }
    }
  }, [params.invoiceId]);

  useEffect(() => { void load(); }, [load, store.version]);

  const selectedLine = useMemo(() => lines.find((l) => l.id === selectedLineId) || null, [lines, selectedLineId]);

  const pickFromLine = useCallback(async (line: InvoiceLine) => {
    setSelectedLineId(line.id);
    const it = await getItem(line.itemId);
    setItem(it);
    setQty(1);
    setRefundStr(String(line.price));
  }, []);

  const pickInvoice = useCallback(async (inv: Invoice) => {
    setInvoice(inv);
    const ls = await getInvoiceLines(inv.id);
    setLines(ls);
    setSelectedLineId('');
    setItem(null);
    if (ls.length === 1) void pickFromLine(ls[0]);
  }, [pickFromLine]);

  const maxQty = selectedLine ? selectedLine.qty : 9999;

  const warrantyInfo = useMemo(() => {
    if (!item || item.warrantyMonths <= 0) return null;
    const base = invoice ? invoice.createdAt : Date.now();
    const exp = new Date(base);
    exp.setMonth(exp.getMonth() + item.warrantyMonths);
    const valid = exp.getTime() >= Date.now();
    return { expiry: exp.getTime(), valid };
  }, [item, invoice]);

  const scanCode = useCallback(() => {
    store.openScanner({
      title: 'Scan return part',
      mode: 'single',
      defaultDirection: 'IN',
      onCode: async (code) => {
        const parsedInvoiceNo = code.toUpperCase().startsWith('HSH-') ? code.toUpperCase() : '';
        if (parsedInvoiceNo) {
          const inv = invoices.find((i) => i.invoiceNo.toUpperCase() === parsedInvoiceNo);
          store.closeScanner();
          if (inv) void pickInvoice(inv);
          else store.toast('Invoice not found in recent list — pick it below');
          return;
        }
        const it = await getItemByCode(code);
        store.closeScanner();
        if (it) {
          setItem(it);
          setSelectedLineId('');
          setRefundStr(String(it.sellingPrice || ''));
          setQty(1);
          store.toast(`${it.name} selected for return`);
        } else {
          store.toast('That code is not in inventory');
        }
      },
    });
  }, [store, invoices, pickInvoice]);

  const submit = useCallback(async () => {
    if (!item) { store.toast('Pick the part being returned'); return; }
    if (qty <= 0) { store.toast('Qty must be above 0'); return; }
    if (selectedLine && qty > selectedLine.qty) { store.toast(`Only ${selectedLine.qty} pcs sold on this invoice`); return; }
    setBusy(true);
    try {
      const rec = await createReturn({
        invoiceId: invoice?.id || '',
        itemId: item.id,
        qty,
        type,
        reason: reason.trim() || type,
        refundAmount: parseMoney(refundStr),
        restock,
        replacementItemId: replacement?.id || '',
        user: store.user?.name || 'Owner',
      });
      store.bump();
      if (type === 'Exchange' && replacement) {
        store.addToCart(replacement.id, qty);
        store.toast(`Return saved. Replacement ${replacement.name} added to Fast Billing — adjust qty & charge the difference.`);
      } else {
        store.toast(`Return saved · refund ${inr(rec.refundAmount)}${restock ? ' · restocked ↑' : ''}`);
      }
      await load();
    } catch (e:any) {
      Alert.alert('Return failed', e?.message || 'Try again');
    } finally { setBusy(false); }
  }, [item, qty, selectedLine, invoice, type, reason, refundStr, restock, replacement, store, load]);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: 120 }}>
      <ScreenHeader
        title="Returns / Warranty"
        subtitle="Refund · restock · exchange"
        onBack={store.goBack}
        right={
          <Pressable onPress={scanCode} style={{
            minHeight: 44, paddingHorizontal: 12, borderRadius: 11, borderWidth: 3, borderColor: COLORS.black,
            backgroundColor: COLORS.lime, alignItems: 'center', justifyContent: 'center',
            shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
          }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>⌗ SCAN</Text>
          </Pressable>
        }
      />

      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        {/* Invoice picker */}
        <View style={{ gap: 8 }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>1 · PICK THE ORIGINAL BILL (OPTIONAL)</Text>
          {invoice ? (
            <NBCard style={{ padding: 12 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.black }}>{invoice.invoiceNo} · {invoice.customerName}</Text>
                <Pressable onPress={() => { setInvoice(null); setLines([]); setSelectedLineId(''); }}>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.red }}>Clear ✕</Text>
                </Pressable>
              </View>
              <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
                {dateFmt(invoice.createdAt)} · total {inr(invoice.total)} · paid {inr(invoice.paidAmount)}
              </Text>
              {lines.map((l) => (
                <Pressable key={l.id} onPress={() => void pickFromLine(l)} style={{ marginTop: 8 }}>
                  <View style={{
                    flexDirection: 'row', gap: 8, alignItems: 'center', borderWidth: 2.5, borderRadius: 11, padding: 9,
                    borderColor: COLORS.black, backgroundColor: selectedLineId === l.id ? COLORS.lime : COLORS.white,
                  }}>
                    <Text style={{ flex: 1, fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }} numberOfLines={1}>
                      {l.name} × {l.qty} sold
                    </Text>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>{inr(l.price)} ea</Text>
                  </View>
                </Pressable>
              ))}
            </NBCard>
          ) : (
            <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              {invoices.slice(0, 12).map((inv) => (
                <Chip key={inv.id} label={`${inv.invoiceNo} · ${inr(inv.total)}`} small onPress={() => void pickInvoice(inv)} />
              ))}
              {invoices.length === 0 ? (
                <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>No bills yet — returns can still be booked manually below.</Text>
              ) : null}
            </ScrollView>
          )}
        </View>

        {/* Manual item picker */}
        <View style={{ gap: 8 }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>2 · PART BEING RETURNED</Text>
          <NBInput
            value={search}
            onChangeText={async (v) => { setSearch(v); setResults(v.trim() ? await searchItemsSimple(v, 15) : []); }}
            placeholder="Search stock by name / SKU… (or tap SCAN)"
          />
          {results.map((it) => (
            <Pressable key={it.id} onPress={() => { setItem(it); setSelectedLineId(''); setRefundStr(String(it.sellingPrice || '')); setSearch(''); setResults([]); }}>
              <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center', borderWidth: 2.5, borderColor: COLORS.black, borderRadius: 12, backgroundColor: COLORS.white, padding: 9 }}>
                <ItemPhoto item={it} size={46} />
                <Text style={{ flex: 1, fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }} numberOfLines={1}>
                  {it.name} · {it.sku}
                </Text>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>PICK</Text>
              </View>
            </Pressable>
          ))}
          {item ? (
            <NBCard style={{ flexDirection: 'row', gap: 10, alignItems: 'center', padding: 12 }}>
              <ItemPhoto item={item} size={58} />
              <View style={{ flex: 1 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 15, color: COLORS.black }} numberOfLines={1}>{item.name}</Text>
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                  {item.sku} · selling {inr(item.sellingPrice)} · stock {item.qty}
                </Text>
                {warrantyInfo ? (
                  <View style={{ marginTop: 4 }}>
                    <Sticker text={warrantyInfo.valid ? `WARRANTY VALID TILL ${dateFmt(warrantyInfo.expiry)}` : `WARRANTY EXPIRED ${dateFmt(warrantyInfo.expiry)}`} variant={warrantyInfo.valid ? 'lime' : 'red'} />
                  </View>
                ) : (
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>No warranty months set on this part.</Text>
                )}
              </View>
            </NBCard>
          ) : null}
        </View>

        {/* Form */}
        <View style={{ gap: 8 }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>3 · RETURN DETAILS</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {RETURN_TYPES.map((tp) => <Chip key={tp} label={tp} selected={type === tp} onPress={() => setType(tp)} small />)}
          </View>
          <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-end' }}>
            <View>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black, marginBottom: 4 }}>QTY RETURNED</Text>
              <QtyStepper value={qty} onChange={setQty} min={1} max={maxQty} />
            </View>
            <View style={{ flex: 1 }}>
              <NBInput label="Refund ₹" value={refundStr} onChangeText={setRefundStr} keyboardType="decimal-pad" hint={selectedLine ? `Sold at ${inr(selectedLine.price)} ea` : 'Edit to actual refund agreed'} />
            </View>
          </View>
          <NBInput label="Reason / complaint" value={reason} onChangeText={setReason} placeholder="e.g. Wrong fitment, customer changed mind, warranty failure…" />
          <Segmented
            options={[{ value: 'yes', label: 'Restock returned pcs ↑' }, { value: 'no', label: 'Do NOT restock' }]}
            value={restock ? 'yes' : 'no'}
            onChange={(v) => setRestock(v === 'yes')}
          />
          {type === 'Exchange' ? (
            <View style={{ gap: 8 }}>
              <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>
                Replacement part: {replacement ? `${replacement.name} (${replacement.sku})` : 'not chosen — pick below or bill it manually after'}
              </Text>
              <NBInput
                value={search}
                onChangeText={async (v) => { setSearch(v); setResults(v.trim() ? await searchItemsSimple(v, 15) : []); }}
                placeholder="Search replacement part…"
              />
              {results.map((it) => (
                <Pressable key={it.id} onPress={() => { setReplacement(it); setSearch(''); setResults([]); }}>
                  <View style={{ borderWidth: 2.5, borderColor: COLORS.black, borderRadius: 11, backgroundColor: COLORS.white, padding: 9 }}>
                    <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }} numberOfLines={1}>
                      {it.name} · {it.sku} · {it.qty} pcs · {inr(it.sellingPrice)}
                    </Text>
                  </View>
                </Pressable>
              ))}
            </View>
          ) : null}
          <NBButton title="Save return ✓" loading={busy} disabled={!item} onPress={() => void submit()} />
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
            Restocked returns go back into stock via a RETURN_IN ledger entry. Refunds on billed customers reduce their khata due automatically.
          </Text>
        </View>

        {/* Warranty service reminders (in-app due list) */}
        {(() => {
          const now = Date.now();
          const dueSoon = history.filter((r) => r.warrantyExpiry > 0 && r.warrantyExpiry <= now + 30 * 24 * 3600 * 1000 && r.warrantyExpiry >= now - 7 * 24 * 3600 * 1000);
          if (!dueSoon.length) return null;
          return (
            <NBCard style={{ gap: 6, backgroundColor: COLORS.bg }}>
              <Text style={{ fontFamily: F.black, fontSize: 13, color: COLORS.black }}>⛨ WARRANTY DUE SOON — SERVICE REMINDER</Text>
              {dueSoon.map((r) => (
                <View key={r.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Sticker text={r.warrantyExpiry < now ? 'EXPIRED' : 'DUE'} variant={r.warrantyExpiry < now ? 'red' : 'lime'} />
                  <Text style={{ flex: 1, fontFamily: F.body, fontSize: 12, color: COLORS.black }} numberOfLines={1}>
                    {r.itemName} · {r.customerName} · till {dateFmt(r.warrantyExpiry)}
                  </Text>
                </View>
              ))}
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>In-app reminder list — Hashmi does not send background notifications.</Text>
            </NBCard>
          );
        })()}

        {/* History */}
        <View style={{ marginTop: 4 }}>
          <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>Return history</Text>
          {!loaded ? (
            <View style={{ gap: 10, marginTop: 8 }}><Skeleton height={96} /><Skeleton height={96} /></View>
          ) : history.length === 0 ? (
            <EmptyState stickerText="NO RETURNS" art="generic" title="No returns booked yet" message="Returns, exchanges and warranty claims will be listed here with refund + warranty expiry." />
          ) : history.map((r) => (
            <NBCard key={r.id} style={{ padding: 12, marginTop: 8 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                <Text style={{ flex: 1, fontFamily: F.bodyBlack, fontSize: 14, color: COLORS.black }} numberOfLines={1}>
                  {r.itemName} × {r.qty}
                </Text>
                <Sticker text={r.type.toUpperCase()} variant={r.type === 'Warranty Claim' ? 'purple' : 'lime'} />
              </View>
              <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
                {dateFmt(r.createdAt)} · refund {inr(r.refundAmount)} · {r.restocked ? 'restocked ↑' : 'not restocked'}
                {r.reason ? ` · ${r.reason}` : ''}
              </Text>
              {r.warrantyExpiry ? (
                <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: r.warrantyExpiry >= Date.now() ? COLORS.purple : COLORS.red }}>
                  Warranty {r.warrantyExpiry >= Date.now() ? 'valid till' : 'expired'} {dateFmt(r.warrantyExpiry)}
                </Text>
              ) : null}
            </NBCard>
          ))}
        </View>
      </View>
    </ScrollView>
  );
}
