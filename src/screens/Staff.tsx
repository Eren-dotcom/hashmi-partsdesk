// Staff PINs (OWNER ONLY) — staff can work the shop but never see earnings
// or purchase prices. PINs are stored hashed, per-member salted.

import { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { F, ModalSheet, NBButton, NBCard, NBInput, ScreenHeader, Skeleton, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { createStaff, listStaff, setStaffActive, setStaffPin } from '../db';
import type { StaffMember } from '../types';

export function StaffScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const isOwner = store.isOwner;
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [adding, setAdding] = useState(false);

  const [resetFor, setResetFor] = useState<StaffMember | null>(null);
  const [newPin, setNewPin] = useState('');
  const [newPin2, setNewPin2] = useState('');

  const load = useCallback(async () => {
    if (!isOwner) return;
    setStaff(await listStaff());
    setLoaded(true);
  }, [isOwner]);

  useEffect(() => { void load(); }, [load, store.version]);

  const validPinFormat = (v: string) => /^\d{4,6}$/.test(v);

  const addStaff = useCallback(async () => {
    if (!name.trim()) { store.toast('Enter staff name'); return; }
    if (!validPinFormat(pin)) { store.toast('PIN must be 4–6 digits'); return; }
    if (pin !== pin2) { store.toast('PINs do not match'); return; }
    setAdding(true);
    try {
      await createStaff(name.trim(), pin);
      store.bump();
      setName(''); setPin(''); setPin2('');
      store.toast('Staff member added ✓ PIN saved on this device');
      await load();
    } catch (e:any) {
      store.toast(e?.message || 'Could not add staff');
    } finally { setAdding(false); }
  }, [name, pin, pin2, store, load]);

  const resetPin = useCallback(async () => {
    if (!resetFor) return;
    if (!validPinFormat(newPin)) { store.toast('PIN must be 4–6 digits'); return; }
    if (newPin !== newPin2) { store.toast('PINs do not match'); return; }
    await setStaffPin(resetFor.id, newPin);
    store.bump();
    setResetFor(null);
    setNewPin(''); setNewPin2('');
    store.toast(`PIN reset for ${resetFor.name}`);
  }, [resetFor, newPin, newPin2, store]);

  if (!isOwner) {
    return (
      <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 10, paddingBottom: insets.bottom + 86 }}>
        <ScreenHeader title="Staff & PINs" onBack={store.goBack} />
        <View style={{ paddingHorizontal: 16, alignItems: 'center', gap: 12, paddingTop: 30 }}>
          <Sticker text="OWNER ONLY" variant="black" />
          <Text style={{ fontFamily: F.black, fontSize: 22, color: COLORS.black, textAlign: 'center' }}>Only the owner manages staff</Text>
          <Text style={{ fontFamily: F.body, fontSize: 13, color: COLORS.muted, textAlign: 'center' }}>
            Staff PINs, earnings visibility and purchase prices are owner-controlled.
          </Text>
          <NBButton title="Switch to Owner view ✓" variant="lime" onPress={() => { store.switchToOwner(); store.toast('Owner view ✓'); }} />
        </View>
      </ScrollView>
    );
  }

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 86 }}>
      <ScreenHeader title="Staff & PINs" subtitle="Staff work the shop — owner sees the money" onBack={store.goBack} badge={<Sticker text="OWNER" variant="black" />} />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <NBCard style={{ backgroundColor: COLORS.purple }}>
          <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.white }}>
            Staff PINs are stored hashed on this phone and verified only in this Staff screen — there is no PIN unlock screen; access is controlled by who holds the phone. Their role automatically hides Earnings and every purchase price
            (part detail, inventory, PO costing). Billing, billing totals and stock ops work exactly the same.
          </Text>
        </NBCard>

        {!loaded ? (
          <View style={{ gap: 10 }}><Skeleton height={92} /><Skeleton height={92} /></View>
        ) : staff.length === 0 ? (
          <Text style={{ fontFamily: F.bodyBold, color: COLORS.muted }}>
            No staff PINs yet. Add your first team member below — the shop works owner-only until then.
          </Text>
        ) : staff.map((m) => (
          <NBCard key={m.id} style={{ padding: 12 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 16, color: COLORS.black }}>{m.name}</Text>
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
                  {m.role} · {m.active ? 'active' : 'disabled'} · PIN hashed on device
                </Text>
              </View>
              <Sticker text={m.active ? 'ACTIVE' : 'OFF'} variant={m.active ? 'lime' : 'black'} />
            </View>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
              <NBButton title="Reset PIN" variant="white" onPress={() => { setResetFor(m); setNewPin(''); setNewPin2(''); }} style={{ flex: 1, paddingVertical: 9, minHeight: 42 }} />
              <NBButton
                title={m.active ? 'Disable' : 'Enable'}
                variant={m.active ? 'black' : 'lime'}
                onPress={() => void (async () => {
                  await setStaffActive(m.id, !m.active);
                  store.bump();
                  await load();
                  store.toast(m.active ? `${m.name} disabled` : `${m.name} enabled`);
                })()}
                style={{ flex: 1, paddingVertical: 9, minHeight: 42 }}
              />
            </View>
          </NBCard>
        ))}

        <View>
          <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>Add staff member</Text>
          <NBCard style={{ marginTop: 8, gap: 10 }}>
            <NBInput label="Staff name" value={name} onChangeText={setName} placeholder="e.g. Imran" />
            <NBInput label="PIN (4–6 digits)" value={pin} onChangeText={setPin} placeholder="••••" keyboardType="number-pad" secureTextEntry hint="Stored hashed on this device. There is no PIN unlock screen." />
            <NBInput label="Repeat PIN" value={pin2} onChangeText={setPin2} placeholder="••••" keyboardType="number-pad" secureTextEntry />
            <NBButton title="＋ Add staff" loading={adding} onPress={() => void addStaff()} />
          </NBCard>
        </View>

          <Pressable onPress={() => Alert.alert('PIN privacy', 'Staff PINs are salted + hashed on this phone, never stored in plaintext, and never synced. There is no PIN unlock screen — staff sign in with their own linked account.')} style={{ alignSelf: 'center' }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>How PIN privacy works →</Text>
        </Pressable>
      </View>

      <ModalSheet visible={!!resetFor} onClose={() => setResetFor(null)} title={`Reset PIN — ${resetFor?.name || ''}`}>
        <View style={{ gap: 10 }}>
          <NBInput label="New PIN (4–6 digits)" value={newPin} onChangeText={setNewPin} keyboardType="number-pad" secureTextEntry />
          <NBInput label="Repeat new PIN" value={newPin2} onChangeText={setNewPin2} keyboardType="number-pad" secureTextEntry />
          <NBButton title="Save new PIN ✓" onPress={() => void resetPin()} />
          <NBButton title="Cancel" variant="white" onPress={() => setResetFor(null)} />
        </View>
      </ModalSheet>
    </ScrollView>
  );
}
