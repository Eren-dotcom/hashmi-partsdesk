import React, { useState } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { SafeAreaView } from 'react-native-safe-area-context';
import { colors, gradients, radius } from '../lib/theme';
import { useApp } from '../context/AppContext';
import { GradientButton, Input, Muted } from '../components/ui';

export default function PinScreen() {
  const { pinReady, setupPins, loginWithPin, showToast } = useApp();
  const [ownerPin, setOwnerPin] = useState('');
  const [staffPin, setStaffPin] = useState('');
  const [pin, setPin] = useState('');
  const [confirmOwner, setConfirmOwner] = useState('');

  const onSetup = async () => {
    try {
      if (ownerPin !== confirmOwner) {
        showToast('Owner PIN confirmation mismatch', 'error');
        return;
      }
      await setupPins(ownerPin, staffPin);
      showToast('PIN setup complete', 'success');
    } catch (e: any) {
      showToast(e?.message || 'Setup failed', 'error');
    }
  };

  const onLogin = async () => {
    const ok = await loginWithPin(pin);
    if (!ok) {
      showToast('Incorrect PIN', 'error');
      setPin('');
    }
  };

  const keys = ['1','2','3','4','5','6','7','8','9','','0','⌫'];

  const tapKey = (k: string) => {
    if (k === '') return;
    if (k === '⌫') {
      if (pinReady) setPin((p) => p.slice(0, -1));
      return;
    }
    if (pinReady) setPin((p) => (p.length < 8 ? p + k : p));
  };

  return (
    <SafeAreaView style={styles.safe}>
      <LinearGradient colors={['#0D1015', '#1A1208']} style={StyleSheet.absoluteFill} />
      <View style={styles.logoRow}>
        <LinearGradient colors={[...gradients.hero]} style={styles.logo}>
          <Text style={styles.logoText}>H</Text>
        </LinearGradient>
        <Text style={styles.title}>Hashmi</Text>
        <Muted>Car Spare Parts Inventory</Muted>
      </View>

      {!pinReady ? (
        <View style={styles.card}>
          <Text style={styles.heading}>First-run PIN setup</Text>
          <Muted style={{ marginBottom: 16 }}>No default PIN. Set owner & staff PINs (min 4 digits). Stored securely, never shown again.</Muted>
          <Input label="Owner PIN" value={ownerPin} onChangeText={setOwnerPin} keyboardType="number-pad" secureTextEntry maxLength={8} placeholder="••••" />
          <Input label="Confirm Owner PIN" value={confirmOwner} onChangeText={setConfirmOwner} keyboardType="number-pad" secureTextEntry maxLength={8} placeholder="••••" />
          <Input label="Staff PIN" value={staffPin} onChangeText={setStaffPin} keyboardType="number-pad" secureTextEntry maxLength={8} placeholder="••••" />
          <GradientButton title="Save & Continue" onPress={onSetup} icon="shield-checkmark" />
        </View>
      ) : (
        <View style={styles.card}>
          <Text style={styles.heading}>Enter PIN</Text>
          <Muted style={{ marginBottom: 12 }}>Owner sees earnings · Staff hides cost & profit</Muted>
          <View style={styles.dots}>
            {[0,1,2,3,4,5,6,7].slice(0, Math.max(4, pin.length || 4)).map((i) => (
              <View key={i} style={[styles.dot, i < pin.length && styles.dotOn]} />
            ))}
          </View>
          <View style={styles.pad}>
            {keys.map((k, i) => (
              <Pressable key={i} onPress={() => tapKey(k)} style={styles.key}>
                <Text style={styles.keyText}>{k}</Text>
              </Pressable>
            ))}
          </View>
          <GradientButton title="Unlock" onPress={onLogin} disabled={pin.length < 4} style={{ marginTop: 8 }} />
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg, padding: 20, justifyContent: 'center' },
  logoRow: { alignItems: 'center', marginBottom: 28 },
  logo: { width: 64, height: 64, borderRadius: 18, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  logoText: { color: '#fff', fontSize: 32, fontWeight: '900' },
  title: { color: colors.text, fontSize: 28, fontWeight: '900' },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.xl,
    padding: 20,
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
  heading: { color: colors.text, fontSize: 18, fontWeight: '800', marginBottom: 6 },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: 10, marginVertical: 16 },
  dot: { width: 12, height: 12, borderRadius: 6, borderWidth: 1, borderColor: colors.amber, backgroundColor: 'transparent' },
  dotOn: { backgroundColor: colors.amber },
  pad: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center' },
  key: { width: '30%', aspectRatio: 1.6, alignItems: 'center', justifyContent: 'center', margin: '1.5%' },
  keyText: { color: colors.text, fontSize: 24, fontWeight: '700' },
});
