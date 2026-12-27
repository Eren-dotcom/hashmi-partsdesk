import React from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, Switch } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, gradients, radius, spacing } from '../lib/theme';
import { LinearGradient } from 'expo-linear-gradient';

function Row({
  icon,
  label,
  onPress,
  color = colors.amber,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  color?: string;
}) {
  return (
    <Pressable onPress={onPress} style={styles.row}>
      <View style={[styles.icon, { backgroundColor: color + '22' }]}>
        <Ionicons name={icon} size={20} color={color} />
      </View>
      <Text style={styles.rowLabel}>{label}</Text>
      <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
    </Pressable>
  );
}

export default function MoreScreen() {
  const nav = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const { tr, isOwner, lang, setLanguage, logoutToPin, hasPinSetup, role, settings } = useApp();

  return (
    <SafeAreaView style={styles.safe} edges={['bottom']}>
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingTop: Math.max(insets.top, 12) + 8, paddingBottom: 40 }}>
        <Text style={styles.title}>{tr('more')}</Text>

        <LinearGradient colors={['#1A1208', '#12161C']} style={styles.profile}>
          <LinearGradient colors={[...gradients.hero]} style={styles.avatar}>
            <Text style={{ color: '#fff', fontWeight: '900', fontSize: 22 }}>H</Text>
          </LinearGradient>
          <View style={{ flex: 1 }}>
            <Text style={styles.shop}>{settings?.shop_name || 'Hashmi'}</Text>
            <Text style={styles.role}>{isOwner ? tr('owner') : tr('staff')} · {settings?.phone || 'Set phone in settings'}</Text>
          </View>
        </LinearGradient>

        <Text style={styles.section}>Business</Text>
        <View style={styles.group}>
          <Row icon="people-outline" label={tr('customers') + ' / Khata'} onPress={() => nav.navigate('Customers')} />
          <Row icon="business-outline" label={tr('suppliers')} onPress={() => nav.navigate('Suppliers')} />
          <Row icon="cart-outline" label={tr('purchaseOrders')} onPress={() => nav.navigate('PurchaseOrders')} />
          <Row icon="document-attach-outline" label="Supplier Invoice → Stock" onPress={() => nav.navigate('SupplierInvoice')} />
          <Row icon="return-down-back-outline" label={tr('returns') + ' / Warranty'} onPress={() => nav.navigate('Returns')} />
          <Row icon="swap-horizontal-outline" label={tr('transfer')} onPress={() => nav.navigate('Transfer')} />
          <Row icon="location-outline" label={tr('locations')} onPress={() => nav.navigate('Locations')} />
          <Row icon="pricetag-outline" label={tr('labels')} onPress={() => nav.navigate('BatchLabels')} />
          <Row icon="warning-outline" label={tr('lowStock') + ' Reorder'} onPress={() => nav.navigate('LowStock')} color={colors.warning} />
          <Row icon="car-outline" label="Fitment Search" onPress={() => nav.navigate('FitmentSearch')} />
          <Row icon="grid-outline" label={tr('categories')} onPress={() => nav.navigate('Categories')} />
        </View>

        {isOwner ? (
          <>
            <Text style={styles.section}>{tr('earnings')} & Reports</Text>
            <View style={styles.group}>
              <Row icon="trending-up-outline" label={tr('earnings')} onPress={() => nav.navigate('Earnings')} color={colors.green} />
              <Row icon="moon-outline" label={tr('closing')} onPress={() => nav.navigate('DailyClosing')} />
              <Row icon="bar-chart-outline" label={tr('reports')} onPress={() => nav.navigate('Reports')} />
            </View>
          </>
        ) : null}

        <Text style={styles.section}>{tr('settings')}</Text>
        <View style={styles.group}>
          <Row icon="storefront-outline" label="Shop profile" onPress={() => nav.navigate('Settings')} />
          <Row icon="cloud-upload-outline" label={tr('backup')} onPress={() => nav.navigate('Backup')} />
          <View style={styles.row}>
            <View style={[styles.icon, { backgroundColor: colors.blue + '22' }]}>
              <Ionicons name="language-outline" size={20} color={colors.blue} />
            </View>
            <Text style={styles.rowLabel}>{tr('language')} (EN / हिं)</Text>
            <Switch
              value={lang === 'hi'}
              onValueChange={(v) => setLanguage(v ? 'hi' : 'en')}
              trackColor={{ false: colors.cardBorder, true: colors.amber }}
              thumbColor="#fff"
            />
          </View>
          <Row icon="mic-outline" label="Voice search" onPress={() => nav.navigate('VoiceSearch')} />
          <Row icon="add-circle-outline" label={tr('addItem')} onPress={() => nav.navigate('AddItem')} />
          {hasPinSetup ? (
            <Row icon="key-outline" label={tr('switchUser')} onPress={logoutToPin} color={colors.textSecondary} />
          ) : null}
          <Row icon="shield-checkmark-outline" label={tr('pinSetup')} onPress={() => nav.navigate('PinSetup')} />
        </View>

        <Text style={styles.ver}>Hashmi v1.0.0 · com.hashmi.inventory · Offline-first</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  title: { color: colors.text, fontSize: 24, fontWeight: '900', marginBottom: 16 },
  profile: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 16,
    borderRadius: radius.xl,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 18,
  },
  avatar: { width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  shop: { color: colors.text, fontWeight: '900', fontSize: 18 },
  role: { color: colors.textMuted, marginTop: 2, fontSize: 12 },
  section: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1,
    marginBottom: 8,
    marginTop: 8,
    textTransform: 'uppercase',
  },
  group: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    marginBottom: 8,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: colors.cardBorder,
    gap: 12,
    minHeight: 52,
  },
  icon: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  rowLabel: { flex: 1, color: colors.text, fontWeight: '600', fontSize: 15 },
  ver: { color: colors.textMuted, textAlign: 'center', marginTop: 24, fontSize: 11 },
});
