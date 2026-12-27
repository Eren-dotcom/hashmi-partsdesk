import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, spacing } from '../lib/theme';
import { GradientButton, Input, KA } from '../components/ui';

export default function SettingsScreen() {
  const nav = useNavigation<any>();
  const { settings, updateShop, showToast } = useApp();
  const [shop_name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [gstin, setGstin] = useState('');
  const [upi_id, setUpi] = useState('');
  const [invoice_prefix, setPrefix] = useState('HSH-');

  useEffect(() => {
    if (settings) {
      setName(settings.shop_name);
      setAddress(settings.address);
      setPhone(settings.phone);
      setGstin(settings.gstin);
      setUpi(settings.upi_id);
      setPrefix(settings.invoice_prefix);
    }
  }, [settings]);

  const save = async () => {
    await updateShop({ shop_name, address, phone, gstin, upi_id, invoice_prefix });
    showToast('Shop profile saved', 'success');
    nav.goBack();
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>Shop profile</Text>
        <View style={{ width: 24 }} />
      </View>
      <KA>
        <ScrollView contentContainerStyle={{ padding: spacing.lg }} keyboardShouldPersistTaps="handled">
          <Input label="Shop name" value={shop_name} onChangeText={setName} />
          <Input label="Address" value={address} onChangeText={setAddress} multiline style={{ minHeight: 70 }} />
          <Input label="Phone" value={phone} onChangeText={setPhone} keyboardType="phone-pad" />
          <Input label="GSTIN" value={gstin} onChangeText={setGstin} autoCapitalize="characters" />
          <Input label="UPI ID" value={upi_id} onChangeText={setUpi} placeholder="shop@upi" autoCapitalize="none" />
          <Input label="Invoice prefix" value={invoice_prefix} onChangeText={setPrefix} placeholder="HSH-" />
          <GradientButton title="Save" onPress={save} icon="save" />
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
