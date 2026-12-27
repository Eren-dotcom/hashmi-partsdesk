import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, FlatList, Pressable } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, radius, spacing } from '../lib/theme';
import { formatQty } from '../lib/utils';
import { EmptyState, GradientButton, Input, OutlineButton, Card } from '../components/ui';

export default function LocationsScreen() {
  const nav = useNavigation<any>();
  const { repo, showToast } = useApp();
  const [list, setList] = useState<any[]>([]);
  const [name, setName] = useState('');

  const load = useCallback(async () => setList(await repo.getLocationCounts()), [repo]);
  useFocusEffect(useCallback(() => { load(); }, [load]));

  const add = async () => {
    if (!name.trim()) return;
    await repo.addLocation(name.trim(), 'Custom');
    setName('');
    showToast('Location added', 'success');
    load();
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>Locations</Text>
        <View style={{ width: 24 }} />
      </View>
      <FlatList
        data={list}
        keyExtractor={(l) => String(l.id)}
        contentContainerStyle={{ padding: 16 }}
        ListHeaderComponent={
          <Card style={{ marginBottom: 12 }}>
            <Text style={{ color: colors.textSecondary, marginBottom: 8 }}>Shop / Godown / custom sites with qty counts</Text>
            <Input label="New location name" value={name} onChangeText={setName} placeholder="e.g. Annex Store" />
            <GradientButton title="Add location" onPress={add} />
          </Card>
        }
        ListEmptyComponent={<EmptyState icon="location-outline" title="No locations" />}
        renderItem={({ item }) => (
          <Card style={{ marginBottom: 8 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <View>
                <Text style={{ color: colors.text, fontWeight: '800', fontSize: 16 }}>{item.name}</Text>
                <Text style={{ color: colors.textMuted }}>{item.type}{item.is_default ? ' · Default' : ''}</Text>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={{ color: colors.amber, fontWeight: '900', fontSize: 18 }}>{formatQty(item.total_qty)}</Text>
                <Text style={{ color: colors.textMuted, fontSize: 11 }}>{item.item_count} items</Text>
              </View>
            </View>
          </Card>
        )}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: 14, paddingBottom: 10 },
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
});
