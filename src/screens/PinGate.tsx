// First-run owner PIN setup + unlock gate (owner / staff).
// No PIN ships with the app — the owner creates theirs on first launch.

import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { F, HLogo, NBButton, NBInput, Segmented, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import * as SecureStore from 'expo-secure-store';
import { listStaff } from '../db';
import type { StaffMember } from '../types';

function PinPad({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫'];
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 12, marginTop: 14 }}>
      {keys.map((k) => (
        <Pressable
          key={k}
          onPress={() => {
            if (k === 'C') onChange('');
            else if (k === '⌫') onChange(value.slice(0, -1));
            else if (value.length < 6) onChange(value + k);
          }}
          style={{
            width: 64, height: 64, borderRadius: 18, borderWidth: 3, borderColor: COLORS.black,
            backgroundColor: k === 'C' ? COLORS.red : COLORS.white,
            alignItems: 'center', justifyContent: 'center',
            shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
          }}
        >
          <Text style={{ fontFamily: F.black, fontSize: 22, color: k === 'C' ? COLORS.white : COLORS.black }}>{k}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function PinDots({ value }: { value: string }) {
  return (
    <View style={{ flexDirection: 'row', gap: 10, justifyContent: 'center', marginTop: 6 }}>
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <View
          key={i}
          style={{
            width: 18, height: 18, borderRadius: 9, borderWidth: 3, borderColor: COLORS.black,
            backgroundColor: i < value.length ? COLORS.purple : COLORS.white,
          }}
        />
      ))}
    </View>
  );
}

export function PinSetupScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [step, setStep] = useState<'name' | 'pin' | 'confirm'>('name');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const create = useCallback(async () => {
    if (pin.length < 4) { setErr('PIN must be at least 4 digits'); return; }
    if (pin !== confirm) { setErr('PINs do not match'); return; }
    setBusy(true);
    try {
      await store.setupOwner(pin, name);
    } catch (e:any) {
      setErr(e?.message || 'Could not save PIN');
    } finally {
      setBusy(false);
    }
  }, [pin, confirm, name, store]);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.lime }} contentContainerStyle={{ paddingTop: insets.top + 28, paddingHorizontal: 22, paddingBottom: 30, alignItems: 'center' }}>
      <HLogo size={104} />
      <Text style={{ fontFamily: F.black, fontSize: 40, color: COLORS.black, marginTop: 14, letterSpacing: 1 }}>HASHMI</Text>
      <Text style={{ fontFamily: F.bodyBold, fontSize: 14, color: COLORS.black }}>Mechanical & Car Spare Parts</Text>
      <View style={{ marginTop: 10 }}><Sticker text="STOCK • SCAN • SELL • SORTED" variant="black" /></View>

      <View style={{
        backgroundColor: COLORS.white, borderWidth: 3, borderColor: COLORS.black, borderRadius: 18,
        padding: 18, marginTop: 26, width: '100%', maxWidth: 420,
        shadowColor: COLORS.black, shadowOffset: { width: 5, height: 5 }, shadowOpacity: 1, shadowRadius: 0, elevation: 4,
      }}>
        <Text style={{ fontFamily: F.black, fontSize: 20, color: COLORS.black }}>Welcome! Set your owner PIN</Text>
        <Text style={{ fontFamily: F.body, fontSize: 13, color: COLORS.muted, marginTop: 4 }}>
          This PIN opens the app and unlocks earnings + purchase prices. Staff get their own PINs later — never share the owner PIN.
        </Text>
        {step === 'name' ? (
          <View style={{ marginTop: 16, gap: 14 }}>
            <NBInput label="Your name (shop owner)" value={name} onChangeText={setName} placeholder="e.g. Hashmi" autoFocus />
            <NBButton title="Continue →" onPress={() => { if (name.trim()) { setErr(''); setStep('pin'); } else setErr('Enter your name'); }} />
          </View>
        ) : step === 'pin' ? (
          <View style={{ marginTop: 10 }}>
            <PinDots value={pin} />
            <PinPad value={pin} onChange={(v) => { setPin(v); setErr(''); }} />
            <NBButton title="Next →" disabled={pin.length < 4} onPress={() => setStep('confirm')} style={{ marginTop: 16 }} />
          </View>
        ) : (
          <View style={{ marginTop: 10 }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.black, textAlign: 'center' }}>ENTER THE SAME PIN AGAIN</Text>
            <PinDots value={confirm} />
            <PinPad value={confirm} onChange={(v) => { setConfirm(v); setErr(''); }} />
            <NBButton title="Create PIN ✓" loading={busy} disabled={confirm.length < 4} onPress={create} style={{ marginTop: 16 }} />
          </View>
        )}
        {err ? (
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.red, textAlign: 'center', marginTop: 12 }}>{err}</Text>
        ) : null}
        <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, textAlign: 'center', marginTop: 12 }}>
          Stored only on this phone (hashed in SecureStore). No default PIN exists.
        </Text>
      </View>
    </ScrollView>
  );
}

export function UnlockScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [mode, setMode] = useState<'owner' | 'staff'>('owner');
  const [pin, setPin] = useState('');
  const [staffList, setStaffList] = useState<StaffMember[]>([]);
  const [selectedStaff, setSelectedStaff] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [failures, setFailures] = useState(0);
  const [lockedUntil, setLockedUntil] = useState(0);
  const [nowTick, setNowTick] = useState(Date.now());

  useEffect(() => {
    if (!lockedUntil) return;
    const t = setInterval(() => setNowTick(Date.now()), 500);
    return () => clearInterval(t);
  }, [lockedUntil]);

  // Lockout survives app restarts (in-memory state alone reset on force-quit).
  useEffect(() => {
    let alive = true;
    (async () => {
      const [f, u] = await Promise.all([
        SecureStore.getItemAsync('hashmi_pin_fails').catch(() => null),
        SecureStore.getItemAsync('hashmi_pin_lock_until').catch(() => null),
      ]);
      if (!alive) return;
      const fails = parseInt(f || '0', 10);
      const until = parseInt(u || '0', 10);
      if (isFinite(fails) && fails > 0) setFailures(fails);
      if (isFinite(until) && until > Date.now()) { setLockedUntil(until); setNowTick(Date.now()); }
    })();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    listStaff().then((s) => {
      const active = s.filter((m) => m.active === 1 && m.role === 'staff');
      setStaffList(active);
      if (active.length) setSelectedStaff(active[0].id);
    }).catch(() => undefined);
  }, []);

  const lockSecsLeft = lockedUntil > nowTick ? Math.ceil((lockedUntil - nowTick) / 1000) : 0;
  const unlock = useCallback(async () => {
    if (lockedUntil > Date.now()) return;
    if (pin.length < 4) { setErr('Enter your PIN'); return; }
    setBusy(true);
    setErr('');
    try {
      const ok = mode === 'owner' ? await store.unlockOwner(pin) : await store.unlockStaff(selectedStaff, pin);
      if (!ok) {
        const next = failures + 1;
        setFailures(next);
        void SecureStore.setItemAsync('hashmi_pin_fails', String(next)).catch(() => undefined);
        if (next >= 5) {
          const cooldownMs = Math.min(5 * 60_000, 30_000 * 2 ** (Math.floor((next - 5) / 3)));
          const until = Date.now() + cooldownMs;
          setLockedUntil(until);
          void SecureStore.setItemAsync('hashmi_pin_lock_until', String(until)).catch(() => undefined);
          setNowTick(Date.now());
          setErr(`Too many wrong PINs. Locked for ${Math.round(cooldownMs / 1000)}s.`);
        } else {
          setErr(`Wrong PIN. ${5 - next} attempt(s) left before a lockout.`);
        }
        setPin('');
      } else {
        setPin('');
        setFailures(0);
        setLockedUntil(0);
        void SecureStore.deleteItemAsync('hashmi_pin_fails').catch(() => undefined);
        void SecureStore.deleteItemAsync('hashmi_pin_lock_until').catch(() => undefined);
      }
    } catch {
      setErr('Could not unlock. Try again.');
    } finally {
      setBusy(false);
    }
  }, [pin, mode, selectedStaff, store, failures, lockedUntil]);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.lime }} contentContainerStyle={{ paddingTop: insets.top + 28, paddingHorizontal: 22, paddingBottom: 30, alignItems: 'center' }}>
      <HLogo size={92} />
      <Text style={{ fontFamily: F.black, fontSize: 36, color: COLORS.black, marginTop: 12, letterSpacing: 1 }}>HASHMI</Text>
      <Text style={{ fontFamily: F.bodyBold, fontSize: 13, color: COLORS.black }}>Stock. Scan. Sell. Sorted.</Text>

      <View style={{
        backgroundColor: COLORS.white, borderWidth: 3, borderColor: COLORS.black, borderRadius: 18,
        padding: 18, marginTop: 24, width: '100%', maxWidth: 420,
        shadowColor: COLORS.black, shadowOffset: { width: 5, height: 5 }, shadowOpacity: 1, shadowRadius: 0, elevation: 4,
      }}>
        <Segmented
          options={[{ value: 'owner', label: 'OWNER' }, { value: 'staff', label: 'STAFF' }]}
          value={mode}
          onChange={(v) => { setMode(v); setPin(''); setErr(''); }}
        />
        {mode === 'staff' ? (
          <View style={{ marginTop: 14, gap: 8 }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>WHO IS WORKING?</Text>
            {staffList.length === 0 ? (
              <Text style={{ fontFamily: F.body, fontSize: 13, color: COLORS.muted }}>
                No staff PINs yet. Unlock as Owner → Staff & PINs to add your team.
              </Text>
            ) : staffList.map((m) => (
              <Pressable
                key={m.id}
                onPress={() => setSelectedStaff(m.id)}
                style={{
                  borderWidth: 3, borderColor: COLORS.black, borderRadius: 12, padding: 12,
                  backgroundColor: selectedStaff === m.id ? COLORS.lime : COLORS.white,
                }}
              >
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 15, color: COLORS.black }}>{m.name}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        <View style={{ marginTop: 12 }}>
          <PinDots value={pin} />
          <PinPad value={pin} onChange={(v) => { setPin(v); setErr(''); }} />
        </View>
        <NBButton
          title={lockSecsLeft > 0 ? `Locked — ${lockSecsLeft}s` : 'Unlock 🔓'}
          loading={busy}
          disabled={lockSecsLeft > 0 || pin.length < 4 || (mode === 'staff' && !selectedStaff)}
          onPress={unlock}
          style={{ marginTop: 16 }}
        />
        {err ? <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.red, textAlign: 'center', marginTop: 12 }}>{err}</Text> : null}
        <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, textAlign: 'center', marginTop: 12 }}>
          Forgot the owner PIN? Clear app data from Android Settings → Apps → Hashmi → Storage to reset the shop PIN setup (local data is wiped — cloud backup restores it).
        </Text>
      </View>
    </ScrollView>
  );
}
