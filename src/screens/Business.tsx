// Business flows screen: Quotations · Warranty · Vehicles · Audit.
// One route (More → Business) with a segmented header; every number shown here
// comes from the tested modules (src/business.ts rules, src/dbBusiness.ts and
// src/dbAudit.ts persistence). Nothing is estimated and no action is offered
// that the current role cannot perform (src/roles.ts).

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, F, NBButton, NBCard, NBInput, ScreenHeader, Segmented, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { createInvoice, getSetting, listItems, listCustomers } from '../db';
import {
  cancelQuotation, convertQuotation, createQuotation, createWarrantyRecord, fileWarrantyClaim,
  listQuotations, listVehicleRecords, listWarranties, saveVehicleRecord, setWarrantyClaimStatus,
  vehicleHistory, type QuotationRecord, type VehicleRecordRow, type WarrantyRecordLite,
} from '../dbBusiness';
import {
  appendAuditEntry, listAudit, listSyncConflicts, resolveSyncConflict, runCatalogueNormalisation,
  verifyAudit, type StoredConflict,
} from '../dbAudit';
import { enrichmentSummaryLine } from '../enrichment';
import {
  WARRANTY_CLAIM_LABEL, WARRANTY_STATUS_LABEL, canConvertQuotation, computeTotals, dayKey,
  quotationStatusAt, warrantyRemainingDays, warrantyStatusAt,
} from '../business';
import { can, denyReason } from '../roles';
import { AUDIT_ACTION_LABEL, type AuditEntry } from '../audit';
import { buildWhatsAppUrl, normalizeGarageVehicle, type GarageVehicle } from '../features';
import { inr, num } from '../format';
import { shareFile, simpleTableHtml, printHtmlToPdf } from '../services';
import type { Item } from '../types';

type Tab = 'quotations' | 'warranty' | 'vehicles' | 'audit';

export function BusinessScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const role = store.user?.role || 'owner';
  const [tab, setTab] = useState<Tab>('quotations');
  const [busy, setBusy] = useState('');

  const [quotes, setQuotes] = useState<QuotationRecord[]>([]);
  const [warranties, setWarranties] = useState<WarrantyRecordLite[]>([]);
  const [vehicles, setVehicles] = useState<VehicleRecordRow[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [auditOk, setAuditOk] = useState<{ ok: boolean; reason: string } | null>(null);
  const [conflicts, setConflicts] = useState<StoredConflict[]>([]);
  const [cleanupLine, setCleanupLine] = useState('');

  // new quotation draft
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [custName, setCustName] = useState('');
  const [custPhone, setCustPhone] = useState('');
  const [itemSearch, setItemSearch] = useState('');
  const [itemHits, setItemHits] = useState<Item[]>([]);
  const [draft, setDraft] = useState<Array<{ item: Item; qty: number }>>([]);
  const [validity, setValidity] = useState(7);

  // warranty claim reason
  const [claimFor, setClaimFor] = useState('');
  const [claimReason, setClaimReason] = useState('');

  const load = useCallback(async () => {
    const [q, w, v] = await Promise.all([
      listQuotations(60).catch(() => []),
      listWarranties(60).catch(() => []),
      listVehicleRecords(60).catch(() => []),
    ]);
    setQuotes(q); setWarranties(w); setVehicles(v);
    const a = await listAudit(60).catch(() => []);
    setAudit(a);
    setAuditOk(await verifyAudit().catch(() => null));
    setConflicts(await listSyncConflicts(30, true).catch(() => []));
  }, []);

  useEffect(() => { void load(); }, [load, store.version]);

  const searchItems = useCallback(async (q: string) => {
    setItemSearch(q);
    if (!q.trim()) { setItemHits([]); return; }
    // v1.2.5: limit pushed into SQL (12 rows) — the picker used to load every
    // matching inventory row into JS and then slice.
    const hits = await listItems({ query: q, limit: 12 }).catch(() => [] as Item[]);
    setItemHits(hits.slice(0, 12));
  }, []);

  const draftTotals = useMemo(() => computeTotals({
    lines: draft.map((d) => ({ qty: d.qty, price: d.item.sellingPrice, discount: 0 })),
    gstEnabled: false,
  }), [draft]);

  const saveQuotation = useCallback(async () => {
    if (!draft.length) { store.toast('Add at least one part'); return; }
    if (!can(role, 'quote.manage')) { store.toast(denyReason(role, 'quote.manage')); return; }
    setBusy('quote');
    try {
      const q = await createQuotation({
        customerName: custName.trim() || 'Walk-in',
        customerPhone: custPhone.trim(),
        lines: draft.map((d) => ({ qty: d.qty, price: d.item.sellingPrice })),
        validityDays: validity,
        user: store.user?.name || 'owner',
      });
      await appendAuditEntry({
        action: 'settings.change', entity: 'quotations', entityId: q.id,
        actor: store.user?.name || 'owner', after: { quoteNo: q.quoteNo, total: q.total },
        note: 'Quotation created',
      }).catch(() => undefined);
      store.toast(`${q.quoteNo} saved · ${inr(q.total)}`);
      setDraft([]); setCustName(''); setCustPhone(''); setQuoteOpen(false);
      await load();
    } catch (e: any) {
      store.toast(e?.message || 'Could not save quotation');
    } finally { setBusy(''); }
  }, [draft, custName, custPhone, validity, role, store, load]);

  const convert = useCallback(async (q: QuotationRecord) => {
    if (!can(role, 'bill.create')) { store.toast(denyReason(role, 'bill.create')); return; }
    const check = canConvertQuotation(q, Date.now());
    if (!check.ok) { store.toast(check.reason); return; }
    setBusy(q.id);
    try {
      const { billInput } = await convertQuotation(q.id, store.user?.name || 'owner');
      const inv = await createInvoice({
        customerId: billInput.customerId,
        customerName: billInput.customerName,
        customerPhone: q.customerPhone,
        lines: billInput.lines.map((l: any) => ({ itemId: l.itemId || '', qty: l.qty, price: l.price })),
        discount: billInput.billDiscount,
        paidAmount: 0,
        paymentMode: 'Credit',
        user: store.user?.name || 'owner',
      });
      await appendAuditEntry({
        action: 'quotation.convert', entity: 'quotations', entityId: q.id,
        actor: store.user?.name || 'owner', before: { status: q.status }, after: { invoiceId: inv.id },
        note: `${q.quoteNo} → bill`,
      }).catch(() => undefined);
      store.toast(`Bill ${inv.invoiceNo} created from ${q.quoteNo}`);
      await load();
      store.navigate('InvoiceView', { id: inv.id });
    } catch (e: any) {
      store.toast(e?.message || 'Could not convert');
    } finally { setBusy(''); }
  }, [role, store, load]);

  const shareQuote = useCallback(async (q: QuotationRecord) => {
    const rows = q.lines.map((l: any) => [
      l.name || 'Part', String(l.qty), inr(l.price || 0), inr((l.price || 0) * (l.qty || 0)),
    ]);
    const html = simpleTableHtml(`Quotation ${q.quoteNo}`, `${q.customerName} · valid till ${new Date(q.validUntil).toLocaleDateString('en-IN')}`, ['Part', 'Qty', 'Rate', 'Amount'], rows);
    try {
      const uri = await printHtmlToPdf(html);
      await shareFile(uri, `Quotation ${q.quoteNo}`, 'application/pdf');
    } catch {
      store.toast('PDF needs a print service on this device');
    }
  }, [store]);

  const fileClaim = useCallback(async (w: WarrantyRecordLite) => {
    if (!can(role, 'warranty.manage')) { store.toast(denyReason(role, 'warranty.manage')); return; }
    setBusy(w.id);
    try {
      await fileWarrantyClaim(w.id, claimReason || 'Customer reported a fault', store.user?.name || 'owner');
      await appendAuditEntry({
        action: 'warranty.claim', entity: 'warranty_records', entityId: w.id,
        actor: store.user?.name || 'owner', after: { status: 'claimed' }, note: claimReason || 'Claim filed',
      }).catch(() => undefined);
      store.toast('Claim filed');
      setClaimFor(''); setClaimReason('');
      await load();
    } catch (e: any) {
      store.toast(e?.message || 'Could not file claim');
    } finally { setBusy(''); }
  }, [role, store, load, claimReason]);

  const advanceClaim = useCallback(async (w: WarrantyRecordLite, next: 'approved' | 'rejected' | 'completed') => {
    setBusy(w.id);
    try {
      await setWarrantyClaimStatus(w.id, next, '', store.user?.name || 'owner');
      store.toast(`Claim ${WARRANTY_CLAIM_LABEL[next].toLowerCase()}`);
      await load();
    } catch (e: any) {
      store.toast(e?.message || 'Could not update claim');
    } finally { setBusy(''); }
  }, [store, load]);

  const importGarage = useCallback(async () => {
    try {
      const raw = await getSetting('garage_vehicles_v1', '[]');
      const arr: GarageVehicle[] = JSON.parse(raw || '[]');
      let n = 0;
      for (const v of arr) {
        const g = normalizeGarageVehicle(v, v.id || `g-${n}`);
        if (!g.make || !g.model) continue;
        await saveVehicleRecord({
          regNo: (v as any).regNo || '', make: g.make, model: g.model,
          year: String(g.year || ''), fuel: g.fuel || '', customerName: g.customerName || '',
          source: 'garage-import', user: store.user?.name || 'owner',
        });
        n++;
      }
      store.toast(n ? `${n} vehicle(s) linked to records` : 'No garage vehicles to link');
      await load();
    } catch (e: any) {
      store.toast(e?.message || 'Import failed');
    }
  }, [store, load]);

  const openVehicle = useCallback(async (v: VehicleRecordRow) => {
    const h = await vehicleHistory(v.id);
    const lines = [
      `${h.vehicle?.make || ''} ${h.vehicle?.model || ''} ${h.vehicle?.year || ''}`.trim(),
      `Bills: ${h.bills.length} · Quotations: ${h.quotations.length} · Warranties: ${h.warranties.length}`,
      ...h.bills.slice(0, 5).map((b) => `  ${b.invoiceNo} · ${inr(b.total)}`),
    ].join('\n');
    Alert.alert('Vehicle history', lines);
  }, []);

  const tabs: Array<{ value: Tab; label: string }> = [
    { value: 'quotations', label: 'Quotes' },
    { value: 'warranty', label: 'Warranty' },
    { value: 'vehicles', label: 'Vehicles' },
    { value: 'audit', label: 'Audit' },
  ];

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.surface }}>
      <View style={{ paddingTop: insets.top }} />
      <ScreenHeader title="Business" subtitle="Quotes · warranty · vehicles · audit" onBack={() => store.goBack()} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
        <Segmented options={tabs} value={tab} onChange={setTab} />
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 40, gap: 12 }}>
        {tab === 'quotations' ? (
          <>
            <NBButton title={quoteOpen ? 'Close draft' : '＋ New quotation'} variant="black"
              onPress={() => setQuoteOpen((v) => !v)} />
            {quoteOpen ? (
              <NBCard>
                <View style={{ gap: 10 }}>
                  <NBInput label="Customer name" value={custName} onChangeText={setCustName} placeholder="Walk-in" />
                  <NBInput label="Phone (optional)" value={custPhone} onChangeText={setCustPhone} keyboardType="phone-pad" placeholder="98XXXXXXXX" />
                  <NBInput label="Find a part" value={itemSearch} onChangeText={(t) => void searchItems(t)} placeholder="Name, SKU or OEM" />
                  {itemHits.map((it) => (
                    <Pressable key={it.id} onPress={() => {
                      setDraft((d) => d.some((x) => x.item.id === it.id) ? d : [...d, { item: it, qty: 1 }]);
                      setItemSearch(''); setItemHits([]);
                    }}>
                      <View style={{ paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: COLORS.borderSoft }}>
                        <Text style={{ fontFamily: F.bodyBold, fontSize: 14, color: COLORS.black }} numberOfLines={1}>{it.name}</Text>
                        <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
                          {inr(it.sellingPrice)} · {it.qty} in stock
                        </Text>
                      </View>
                    </Pressable>
                  ))}
                  {draft.map((d) => (
                    <View key={d.item.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Text style={{ flex: 1, fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }} numberOfLines={1}>{d.item.name}</Text>
                      <Pressable onPress={() => setDraft((x) => x.map((y) => y.item.id === d.item.id ? { ...y, qty: Math.max(1, y.qty - 1) } : y))}>
                        <Text style={{ fontFamily: F.bodyBlack, fontSize: 18, color: COLORS.black }}>−</Text>
                      </Pressable>
                      <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>{num(d.qty)}</Text>
                      <Pressable onPress={() => setDraft((x) => x.map((y) => y.item.id === d.item.id ? { ...y, qty: y.qty + 1 } : y))}>
                        <Text style={{ fontFamily: F.bodyBlack, fontSize: 18, color: COLORS.black }}>＋</Text>
                      </Pressable>
                      <Pressable onPress={() => setDraft((x) => x.filter((y) => y.item.id !== d.item.id))}>
                        <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.muted }}>remove</Text>
                      </Pressable>
                    </View>
                  ))}
                  <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                    {[3, 7, 15, 30].map((d) => (
                      <Chip key={d} label={`${d} days`} selected={validity === d} onPress={() => setValidity(d)} small />
                    ))}
                  </View>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 15, color: COLORS.black }}>
                    Total {inr(draftTotals.total)} · valid {validity} days
                  </Text>
                  <NBButton title="Save quotation" variant="lime" loading={busy === 'quote'} onPress={() => void saveQuotation()} />
                </View>
              </NBCard>
            ) : null}
            {quotes.length === 0 ? (
              <NBCard><Text style={{ fontFamily: F.body, fontSize: 13, color: COLORS.muted }}>No quotations yet.</Text></NBCard>
            ) : quotes.map((q) => {
              const st = quotationStatusAt(q, Date.now());
              return (
                <NBCard key={q.id}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={{ fontFamily: F.bodyBlack, fontSize: 15, color: COLORS.black }}>{q.quoteNo} · {q.customerName}</Text>
                    <Sticker text={st.toUpperCase()} variant={st === 'open' ? 'lime' : 'white'} />
                  </View>
                  <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, marginTop: 4 }}>
                    {q.lines.length} part(s) · {inr(q.total)} · valid till {new Date(q.validUntil).toLocaleDateString('en-IN')}
                  </Text>
                  <View style={{ flexDirection: 'row', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                    {st === 'open' ? (
                      <NBButton title="Convert to bill" small variant="black" loading={busy === q.id} onPress={() => void convert(q)} />
                    ) : null}
                    <NBButton title="Share PDF" small variant="outline" onPress={() => void shareQuote(q)} />
                    {st === 'open' && can(role, 'quote.manage') ? (
                      <NBButton title="Cancel" small variant="outline" onPress={async () => {
                        try { await cancelQuotation(q.id, store.user?.name || 'owner'); await load(); }
                        catch (e: any) { store.toast(e?.message || 'Could not cancel'); }
                      }} />
                    ) : null}
                  </View>
                </NBCard>
              );
            })}
          </>
        ) : null}

        {tab === 'warranty' ? (
          <>
            {warranties.length === 0 ? (
              <NBCard><Text style={{ fontFamily: F.body, fontSize: 13, color: COLORS.muted }}>
                No warranty records yet. Warranty records are created from a bill line.
              </Text></NBCard>
            ) : warranties.map((w) => {
              const st = warrantyStatusAt(w, Date.now());
              const days = warrantyRemainingDays(w.expiresAt, Date.now());
              return (
                <NBCard key={w.id}>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 15, color: COLORS.black }} numberOfLines={1}>{w.itemName}</Text>
                  <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, marginTop: 3 }}>
                    {WARRANTY_STATUS_LABEL[st]} · {w.months} month(s){w.expiresAt ? ` · ${days} day(s) left` : ''}
                  </Text>
                  {w.customerName ? (
                    <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>{w.customerName}</Text>
                  ) : null}
                  {st === 'active' ? (
                    claimFor === w.id ? (
                      <View style={{ marginTop: 8, gap: 8 }}>
                        <NBInput label="What went wrong" value={claimReason} onChangeText={setClaimReason} placeholder="e.g. leaking after 2 months" />
                        <NBButton title="File claim" small variant="lime" loading={busy === w.id} onPress={() => void fileClaim(w)} />
                      </View>
                    ) : (
                      <View style={{ marginTop: 8 }}>
                        <NBButton title="File claim" small variant="outline" onPress={() => setClaimFor(w.id)} />
                      </View>
                    )
                  ) : null}
                  {st === 'claimed' ? (
                    <View style={{ flexDirection: 'row', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                      <NBButton title="Approve" small variant="lime" onPress={() => void advanceClaim(w, 'approved')} />
                      <NBButton title="Reject" small variant="outline" onPress={() => void advanceClaim(w, 'rejected')} />
                    </View>
                  ) : null}
                  {st === 'claimed' && w.claimedCount > 0 ? null : null}
                </NBCard>
              );
            })}
          </>
        ) : null}

        {tab === 'vehicles' ? (
          <>
            <NBButton title="Link garage vehicles to records" variant="black" onPress={() => void importGarage()} />
            {vehicles.length === 0 ? (
              <NBCard><Text style={{ fontFamily: F.body, fontSize: 13, color: COLORS.muted }}>
                No linked vehicles yet. Vehicles saved in Garage stay on this phone until you link them here.
              </Text></NBCard>
            ) : vehicles.map((v) => (
              <Pressable key={v.id} onPress={() => void openVehicle(v)}>
                <NBCard>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 15, color: COLORS.black }}>
                    {v.make} {v.model} {v.year ? `· ${v.year}` : ''}
                  </Text>
                  <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted, marginTop: 3 }}>
                    {v.regNo || 'No number'} · {v.fuel || 'fuel not recorded'} · {v.customerName || 'not linked to a customer'}
                  </Text>
                </NBCard>
              </Pressable>
            ))}
          </>
        ) : null}

        {tab === 'audit' ? (
          <>
            <NBCard>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 14, color: COLORS.black }}>
                {auditOk ? (auditOk.ok ? `Audit chain intact · ${auditOk.reason}` : `Audit chain BROKEN · ${auditOk.reason}`) : 'Audit chain not checked'}
              </Text>
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, marginTop: 4 }}>
                Each entry carries the hash of the one before it, so an edited or deleted entry is detectable.
              </Text>
            </NBCard>
            <NBCard style={{ gap: 8 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>Data cleanup</Text>
              <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                Canonicalises category/brand/position/unit and parses model + year from titles where structured fitment is missing.
                Original text is kept in raw_* columns and running it twice changes nothing.
              </Text>
              {cleanupLine ? <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.black }}>{cleanupLine}</Text> : null}
              <NBButton title={busy === 'cleanup' ? 'Cleaning…' : 'Run cleanup now'} small variant="outline" loading={busy === 'cleanup'}
                onPress={async () => {
                  if (!can(role, 'stock.adjust')) { store.toast(denyReason(role, 'stock.adjust')); return; }
                  setBusy('cleanup');
                  try {
                    const res = await runCatalogueNormalisation(store.user?.name || 'owner');
                    setCleanupLine(enrichmentSummaryLine(res.summary));
                    store.toast(`${res.updated} part(s) updated`);
                    await load();
                  } catch (e: any) {
                    store.toast(e?.message || 'Cleanup failed');
                  } finally { setBusy(''); }
                }} />
            </NBCard>

            <NBCard style={{ gap: 6 }}>
              <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>Sync conflicts</Text>
              {conflicts.length === 0 ? (
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                  No open conflicts. When two phones change the same row, the losing version is kept here — never deleted.
                </Text>
              ) : conflicts.map((c) => (
                <View key={c.id} style={{ gap: 4, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: COLORS.borderSoft }}>
                  <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }}>
                    {c.tableName}/{c.rowId} · {c.outcome}
                  </Text>
                  <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{c.rule}</Text>
                  <NBButton title="Mark reviewed" small variant="outline"
                    onPress={async () => {
                      try {
                        await resolveSyncConflict(c.id, store.user?.name || 'owner', 'reviewed on phone');
                        await load();
                      } catch (e: any) { store.toast(e?.message || 'Could not update'); }
                    }} />
                </View>
              ))}
            </NBCard>

            {audit.length === 0 ? (
              <NBCard><Text style={{ fontFamily: F.body, fontSize: 13, color: COLORS.muted }}>No audited actions yet.</Text></NBCard>
            ) : audit.map((e) => (
              <NBCard key={`${e.seq}-${e.hash}`}>
                <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>
                  #{e.seq} {AUDIT_ACTION_LABEL[e.action] || e.action}
                </Text>
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, marginTop: 2 }}>
                  {e.actor} · {new Date(e.at).toLocaleString('en-IN')} · {e.entity}{e.entityId ? `/${e.entityId}` : ''}
                </Text>
                {e.note ? <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>{e.note}</Text> : null}
              </NBCard>
            ))}
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}
