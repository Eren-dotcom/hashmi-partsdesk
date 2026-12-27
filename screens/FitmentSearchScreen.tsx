import React, { useState } from 'react';
import { View, Text, StyleSheet, FlatList, Pressable } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, radius, spacing } from '../lib/theme';
import { formatQty, locationLabel } from '../lib/utils';
import { EmptyState, GradientButton, Input } from '../components/ui';
import { Item } from '../lib/types';

export default function FitmentSearchScreen() {
  const nav = useNavigation<any>();
  const { repo } = useApp();
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [year, setYear] = useState('');
  const [items, setItems] = useState<Item[] | null>(null);

  const search = async () => {
    const list = await repo.getItems({ make, model, year });
    setItems(list);
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>Fitment search</Text>
        <View style={{ width: 24 }} />
      </View>
      <View style={{ padding: 16 }}>
        <Input label="Make" value={make} onChangeText={setMake} placeholder="Maruti / Hyundai / Honda" />
        <Input label="Model" value={model} onChangeText={setModel} placeholder="Swift / i20" />
        <Input label="Year" value={year} onChangeText={setYear} placeholder="2018" keyboardType="number-pad" />
        <GradientButton title="Search parts" onPress={search} icon="car-sport" />
      </View>
      <FlatList
        data={items || []}
        keyExtractor={(i) => String(i.id)}
        contentContainerStyle={{ padding: 16 }}
        ListEmptyComponent={
          items ? <EmptyState icon="car-outline" title="No matching parts" subtitle="Add fitment on items while creating them." /> : null
        }
        renderItem={({ item }) => (
          <Pressable onPress={() => nav.navigate('ItemDetail', { id: item.id })} style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{item.name}</Text>
              <Text style={styles.meta}>{item.brand} · {locationLabel(item.rack, item.shelf, item.bin)}</Text>
            </View>
            <Text style={{ color: colors.amber, fontWeight: '900' }}>{formatQty(item.qty)}</Text>
          </Pressable>
        )}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: 14, paddingBottom: 10 },
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
  row: { flexDirection: 'row', backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.cardBorder, padding: 14, marginBottom: 8 },
  name: { color: colors.text, fontWeight: '800' },
  meta: { color: colors.textMuted, fontSize: 11, marginTop: 2 },
});
