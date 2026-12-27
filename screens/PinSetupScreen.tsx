import React, { useState } from 'react';
import { View, Text, StyleSheet, Pressable, ScrollView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, spacing } from '../lib/theme';
import { Card, GradientButton, Input, KA } from '../components/ui';

export default function PinSetupScreen() {
  const nav = useNavigation<any>();
  const { setupPins, showToast, logoutToPin } = useApp();
  const [ownerPin, setOwnerPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [staffPin, setStaffPin] = useState('');

  const save = async () => {
    try {
      if (ownerPin !== confirm) return showToast('Owner PIN mismatch', 'error');
      await setupPins(ownerPin, staffPin);
      showToast('PINs saved securely', 'success');
      logoutToPin();
      nav.goBack();
    } catch (e: any) {
      showToast(e?.message || 'Failed', 'error');
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>PIN setup</Text>
        <View style={{ width: 24 }} />
      </View>
      <KA>
        <ScrollView contentContainerStyle={{ padding: spacing.lg }}>
          <Card>
            <Text style={{ color: colors.textSecondary, lineHeight: 20 }}>
              No default PIN. Owner PIN unlocks earnings, purchase cost & reports. Staff PIN hides those. PINs are stored securely and never displayed after save.
            </Text>
          </Card>
          <Input label="Owner PIN" value={ownerPin} onChangeText={setOwnerPin} secureTextEntry keyboardType="number-pad" maxLength={8} />
          <Input label="Confirm owner PIN" value={confirm} onChangeText={setConfirm} secureTextEntry keyboardType="number-pad" maxLength={8} />
          <Input label="Staff PIN" value={staffPin} onChangeText={setStaffPin} secureTextEntry keyboardType="number-pad" maxLength={8} />
          <GradientButton title="Save PINs" onPress={save} icon="shield-checkmark" />
        </ScrollView>
      </KA>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: 14, paddingBottom: 10 },
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
});
