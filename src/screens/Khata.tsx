// (8) Udhaar Ledger — khata balances, payments, WhatsApp reminders, khata QR.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Image, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  AvatarTile, Chip, EmptyState, F, ModalSheet, NBButton, NBCard, NBInput, ScreenHeader, Segmented, Skeleton, Sticker,
} from '../components';
import { COLORS, CUSTOMER_TYPES, PAYMENT_MODES } from '../constants';
import { useStore } from '../store';
import {
  addKhataEntry, createCustomer, deleteCustomer, getCustomerHisab, getKhataEntries,
  listCustomers, recordKhataPayment,
} from '../db';
import { dateFmt, dateTimeFmt, inr, num, parseMoney } from '../format';
import type { Customer, KhataEntry } from '../types';
import { openWhatsApp, parseScannedCode, qrDataUrl, speakOrNotify } from '../services';

export function KhataScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [search, setSearch] = useState('');
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [entries, setEntries] = useState<KhataEntry[]>([]);
  const [hisab, setHisab] = useState({ due: 0, paidTotal: 0, billedTotal: 0 });
  const [khataQr, setKhataQr] = useState('');
  const [loaded, setLoaded] = useState(false);

  const [addOpen, setAddOpen] = useState(false);
  const [ncName, setNcName] = useState('');
  const [ncPhone, setNcPhone] = useState('');
  const [ncType, setNcType] = useState('Retail');
  const [ncAddress, setNcAddress] = useState('');
  const [ncOpening, setNcOpening] = useState('');

  const [payOpen, setPayOpen] = useState(false);
  const [payAmt, setPayAmt] = useState('');
  const [payMode, setPayMode] = useState('Cash');

  const [entryOpen, setEntryOpen] = useState(false);
  const [entryAmt, setEntryAmt] = useState('');
  const [entryDir, setEntryDir] = useState<'add' | 'reduce'>('add');
  const [entryNote, setEntryNote] = useState('');

  const load = useCallback(async () => {
    const list = await listCustomers(search);
    setCustomers(list);
    if (selectedId) {
      const [es, hs] = await Promise.all([getKhataEntries(selectedId), getCustomerHisab(selectedId)]);
      setEntries(es);
      setHisab(hs);
    }
    setLoaded(true);
  }, [search, selectedId]);

  useEffect(() => { void load(); }, [load, store.version]);

  const selected = useMemo(() => customers.find((c) => c.id === selectedId) || null, [customers, selectedId]);

  useEffect(() => {
    let live = true;
    (async () => {
      if (selected) {
        const qr = await qrDataUrl(JSON.stringify({
          type: 'hashmi-customer', customerId: selected.id, phone: selected.phone, name: selected.name,
        })).catch(() => '');
        if (live) setKhataQr(qr);
      } else if (live) setKhataQr('');
    })();
    return () => { live = false; };
  }, [selected]);

  const totalUdhaar = useMemo(
    () => customers.filter((c) => c.dueBalance > 0).reduce((s, c) => s + c.dueBalance, 0),
    [customers],
  );
  const dueCount = customers.filter((c) => c.dueBalance > 0).length;

  const selectCustomer = useCallback(async (id: string) => {
    setSelectedId(id);
    const [es, hs] = await Promise.all([getKhataEntries(id), getCustomerHisab(id)]);
    setEntries(es);
    setHisab(hs);
  }, []);

  const createNew = useCallback(async () => {
    if (!ncName.trim()) { store.toast('Enter customer name'); return; }
    const created = await createCustomer({
      name: ncName.trim(), phone: ncPhone.trim(), address: ncAddress.trim(),
      type: ncType, openingDue: parseMoney(ncOpening),
    }, store.user?.name || 'Owner');
    store.bump();
    setAddOpen(false);
    setNcName(''); setNcPhone(''); setNcAddress(''); setNcOpening('');
    await selectCustomer(created.id);
    store.toast('Customer added to khata');
    await load();
  }, [ncName, ncPhone, ncAddress, ncType, ncOpening, store, selectCustomer, load]);

  const doPayment = useCallback(async () => {
    if (!selected) return;
    const amt = parseMoney(payAmt);
    if (!(amt > 0)) { store.toast('Enter amount'); return; }
    if (amt > selected.dueBalance + 0.001) { store.toast(`More than due ${inr(selected.dueBalance)}`); return; }
    try {
      await recordKhataPayment(selected.id, amt, payMode, 'Udhaar payment received', store.user?.name || 'Owner');
      store.bump();
      setPayOpen(false);
      setPayAmt('');
      store.toast('Payment recorded ✓ Hisab clear!');
      await selectCustomer(selected.id);
      await load();
    } catch (e:any) {
      store.toast(e?.message || 'Payment failed');
    }
  }, [selected, payAmt, payMode, store, selectCustomer, load]);

  const doEntry = useCallback(async () => {
    if (!selected) return;
    const amt = parseMoney(entryAmt);
    if (!(amt > 0)) { store.toast('Enter amount'); return; }
    try {
      await addKhataEntry(selected.id, entryDir === 'add' ? amt : -amt, entryNote || (entryDir === 'add' ? 'Manual udhaar entry' : 'Manual reduction'), store.user?.name || 'Owner');
      store.bump();
      setEntryOpen(false);
      setEntryAmt('');
      setEntryNote('');
      await selectCustomer(selected.id);
      await load();
      store.toast('Khata entry saved');
    } catch (e:any) {
      store.toast(e?.message || 'Entry failed');
    }
  }, [selected, entryAmt, entryDir, entryNote, store, selectCustomer, load]);

  const remind = useCallback(async (c: Customer) => {
    const msg = `Namaste ${c.name}, aapka udhaar balance ${inr(c.dueBalance)} hai (${store.settings?.shopName || 'Hashmi'}). Kripya bhugtan karein. Dhanyavaad!`;
    const ok = await openWhatsApp(c.phone, msg);
    if (!ok) store.toast('Enter a 10-digit mobile on the customer first');
  }, [store.settings]);

  const scanKhata = useCallback(() => {
    store.openScanner({
      title: 'Scan khata QR',
      mode: 'single',
      defaultDirection: 'IN',
      onCode: async (code) => {
        const parsed = parseScannedCode(code);
        let found: Customer | undefined;
        if (parsed.customerId) found = customers.find((c) => c.id === parsed.customerId);
        if (!found && parsed.phone) found = customers.find((c) => c.phone.replace(/\D/g, '') === parsed.phone.replace(/\D/g, ''));
        if (!found) {
          const all = await listCustomers(parsed.sku || code);
          found = all[0];
        }
        store.closeScanner();
        if (found) {
          await selectCustomer(found.id);
          store.toast(`${found.name} — due ${inr(found.dueBalance)}`);
        } else {
          store.toast('No khata customer matches that QR');
        }
      },
    });
  }, [store, customers, selectCustomer]);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: 40 }}>
      <ScreenHeader
        title="Udhaar Ledger"
        subtitle="HISAB CLEAR = BUSINESS CLEAR"
        onBack={store.goBack}
        badge={<Sticker text={`${dueCount} DUE`} variant="purple" />}
        right={
          <Pressable onPress={scanKhata} style={{
            minHeight: 44, paddingHorizontal: 12, borderRadius: 11, borderWidth: 3, borderColor: COLORS.black,
            backgroundColor: COLORS.lime, alignItems: 'center', justifyContent: 'center',
            shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
          }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black }}>⌗ QR</Text>
          </Pressable>
        }
      />

      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <View style={{
          backgroundColor: COLORS.black, borderWidth: 3, borderColor: COLORS.black, borderRadius: 16, padding: 16,
          shadowColor: COLORS.purple, shadowOffset: { width: 4, height: 4 }, shadowOpacity: 1, shadowRadius: 0, elevation: 3,
        }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.lime, letterSpacing: 1 }}>TOTAL UDHAAR</Text>
          <Text style={{ fontFamily: F.black, fontSize: 36, color: COLORS.lime }}>{inr(totalUdhaar)}</Text>
          <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.white }}>
            {num(customers.length)} customers · {dueCount} with dues
          </Text>
          <NBButton
            title="COLLECT →"
            disabled={dueCount === 0}
            onPress={() => {
              const top = [...customers].filter((c) => c.dueBalance > 0).sort((a, b) => b.dueBalance - a.dueBalance)[0];
              if (top) void selectCustomer(top.id);
            }}
            style={{ marginTop: 10 }}
          />
        </View>

        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <NBInput value={search} onChangeText={setSearch} placeholder="Search customer / mobile…" />
          </View>
          <NBButton title="＋ ADD CUSTOMER" variant="lime" onPress={() => setAddOpen(true)} style={{ alignSelf: 'flex-end' }} />
        </View>

        {/* Selected customer detail */}
        {selected ? (
          <NBCard>
            <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
              <AvatarTile name={selected.name} size={56} />
              <View style={{ flex: 1 }}>
                <Text style={{ fontFamily: F.black, fontSize: 19, color: COLORS.black }}>{selected.name}</Text>
                <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
                  {selected.phone || 'no phone'} · {selected.type}{selected.address ? ` · ${selected.address}` : ''}
                </Text>
                <View style={{ flexDirection: 'row', gap: 12, marginTop: 6 }}>
                  <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.purple }}>DUE {inr(hisab.due)}</Text>
                  <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>PAID {inr(hisab.paidTotal)}</Text>
                </View>
              </View>
              {khataQr ? (
                <Image source={{ uri: khataQr }} style={{ width: 74, height: 74, borderWidth: 2.5, borderColor: COLORS.black, borderRadius: 10 }} />
              ) : null}
            </View>
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, marginTop: 4 }}>
              Scan the QR above from the Khata scanner to open this khata instantly. Total billed in khata: {inr(hisab.billedTotal)}
            </Text>

            <View style={{ gap: 8, marginTop: 10 }}>
              {entries.length === 0 ? (
                <Text style={{ fontFamily: F.body, color: COLORS.muted }}>No khata entries yet for this customer.</Text>
              ) : entries.map((e) => (
                <View key={e.id} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8, borderBottomWidth: 1.5, borderBottomColor: COLORS.borderSoft, paddingVertical: 5 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontFamily: F.bodyBold, fontSize: 12, color: COLORS.black }} numberOfLines={1}>
                      {dateFmt(e.createdAt)} · {e.note || e.type.replace('_', ' ')}
                    </Text>
                    <Text style={{ fontFamily: F.body, fontSize: 10, color: COLORS.muted }}>{e.mode} · {timeText(e.createdAt)}</Text>
                  </View>
                  <Text style={{
                    fontFamily: F.bodyBlack, fontSize: 13,
                    color: e.amount >= 0 ? COLORS.purple : COLORS.black,
                  }}>
                    {e.amount >= 0 ? '+' : '−'}{inr(Math.abs(e.amount))}
                  </Text>
                </View>
              ))}
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', borderTopWidth: 2.5, borderTopColor: COLORS.black, paddingTop: 6 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>Balance due</Text>
                <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.purple }}>{inr(hisab.due)}</Text>
              </View>
            </View>

            <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
              <NBButton title="＋ Add entry" variant="white" onPress={() => setEntryOpen(true)} style={{ flex: 1 }} />
              <NBButton title="Record payment →" disabled={hisab.due <= 0} onPress={() => { setPayAmt(String(Math.round(hisab.due))); setPayOpen(true); }} style={{ flex: 1 }} />
            </View>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
              <NBButton title="💬 WhatsApp reminder" variant="black" onPress={() => void remind(selected)} style={{ flex: 1 }} textStyle={{ color: COLORS.lime }} />
              <NBButton title="🔊 Hear balance" variant="white" onPress={() => speakOrNotify(`${selected.name} ka udhaar balance ${inr(hisab.due)} hai.`, store.lang, (m) => store.toast(m))} style={{ flex: 1 }} />
            </View>
            {selected.dueBalance <= 0 ? (
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 }}>
                <Sticker text="HISAB CLEAR ✓" variant="lime" />
                <Pressable onPress={() => {
                  Alert.alert('Delete customer?', `${selected.name} has no due. Remove from khata?`, [
                    { text: 'Cancel', style: 'cancel' },
                    {
                      text: 'Delete', style: 'destructive',
                      onPress: () => void (async () => {
                        try {
                          await deleteCustomer(selected.id);
                          setSelectedId('');
                          store.bump();
                          await load();
                          store.toast('Customer removed');
                        } catch (e:any) { store.toast(e?.message || 'Delete failed'); }
                      })(),
                    },
                  ]);
                }}>
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.red }}>Delete customer</Text>
                </Pressable>
              </View>
            ) : null}
          </NBCard>
        ) : null}

        {/* Customer list */}
        {!loaded ? (
          <View style={{ gap: 10 }}><Skeleton height={88} /><Skeleton height={88} /><Skeleton height={88} /></View>
        ) : customers.length === 0 ? (
          <EmptyState
            stickerText="₹0 UDHAAR" art="khata"
            title="No customers in khata yet"
            message="Customers appear here when you bill on credit or add them manually. The ledger starts at a true ₹0."
            actionLabel="＋ Add customer"
            onAction={() => setAddOpen(true)}
          />
        ) : customers.map((c) => (
          <Pressable key={c.id} onPress={() => void selectCustomer(c.id)}>
            <View style={{
              flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: COLORS.white,
              borderWidth: 3, borderColor: selectedId === c.id ? COLORS.purple : COLORS.black, borderRadius: 16, padding: 12,
              shadowColor: COLORS.black, shadowOffset: { width: 4, height: 4 }, shadowOpacity: 1, shadowRadius: 0, elevation: 3,
            }}>
              <AvatarTile name={c.name} color={c.dueBalance > 0 ? COLORS.purple : COLORS.lime} />
              <View style={{ flex: 1 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 15, color: COLORS.black }} numberOfLines={1}>{c.name}</Text>
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>
                  {c.phone || 'no phone'} · {c.type}
                </Text>
              </View>
              {c.dueBalance > 0 ? (
                <Sticker text={`${inr(c.dueBalance)} DUE`} variant="purple" />
              ) : (
                <Sticker text="PAID ✓" variant="lime" />
              )}
              <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>›</Text>
            </View>
          </Pressable>
        ))}
      </View>

      {/* Add customer */}
      <ModalSheet visible={addOpen} onClose={() => setAddOpen(false)} title="Add customer">
        <View style={{ gap: 10 }}>
          <NBInput label="Name *" value={ncName} onChangeText={setNcName} placeholder="Customer / garage name" />
          <NBInput label="Mobile" value={ncPhone} onChangeText={setNcPhone} placeholder="10-digit mobile (WhatsApp)" keyboardType="phone-pad" />
          <NBInput label="Address" value={ncAddress} onChangeText={setNcAddress} placeholder="Area / shop address" />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {CUSTOMER_TYPES.map((tp) => <Chip key={tp} label={tp} selected={ncType === tp} onPress={() => setNcType(tp)} small />)}
          </View>
          <NBInput label="Opening udhaar due ₹ (if any)" value={ncOpening} onChangeText={setNcOpening} placeholder="0" keyboardType="decimal-pad" hint="Previous balance brought forward — becomes the OPENING khata entry." />
          <NBButton title="Save customer ✓" onPress={() => void createNew()} />
        </View>
      </ModalSheet>

      {/* Record payment */}
      <ModalSheet visible={payOpen} onClose={() => setPayOpen(false)} title="Record payment">
        <View style={{ gap: 10 }}>
          <Text style={{ fontFamily: F.bodyBold, fontSize: 14, color: COLORS.black }}>
            {selected?.name} · due {inr(selected?.dueBalance || 0)}
          </Text>
          <NBInput label="Amount received ₹" value={payAmt} onChangeText={setPayAmt} keyboardType="decimal-pad" />
          <Segmented options={PAYMENT_MODES.map((m) => ({ value: m, label: m }))} value={payMode} onChange={setPayMode} />
          <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
            Applied FIFO to the oldest unpaid invoices first.
          </Text>
          <NBButton title="Record payment ✓" onPress={() => void doPayment()} />
        </View>
      </ModalSheet>

      {/* Manual entry */}
      <ModalSheet visible={entryOpen} onClose={() => setEntryOpen(false)} title="Khata entry">
        <View style={{ gap: 10 }}>
          <Segmented
            options={[{ value: 'add', label: '＋ Add due' }, { value: 'reduce', label: '− Reduce due' }]}
            value={entryDir}
            onChange={setEntryDir}
          />
          <NBInput label="Amount ₹" value={entryAmt} onChangeText={setEntryAmt} keyboardType="decimal-pad" />
          <NBInput label="Note" value={entryNote} onChangeText={setEntryNote} placeholder="e.g. Old balance, discount adjustment…" />
          <NBButton title="Save entry ✓" onPress={() => void doEntry()} />
        </View>
      </ModalSheet>
    </ScrollView>
  );
}

function timeText(ts: number): string {
  return dateTimeFmt(ts).split('· ')[1] || '';
}
