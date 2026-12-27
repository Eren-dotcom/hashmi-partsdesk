import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, FlatList, Pressable } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, radius, spacing } from '../lib/theme';
import { GradientButton, Input, Card } from '../components/ui';

export default function CategoriesScreen() {
  const nav = useNavigation<any>();
  const { categories, repo, refreshAll, showToast } = useApp();
  const [name, setName] = useState('');
  const [counts, setCounts] = useState<Record<number, number>>({});

  useFocusEffect(
    useCallback(() => {
      (async () => {
        const items = await repo.getItems();
        const map: Record<number, number> = {};
        items.forEach((i) => {
          if (i.category_id) map[i.category_id] = (map[i.category_id] || 0) + 1;
        });
        setCounts(map);
      })();
    }, [repo])
  );

  const add = async () => {
    if (!name.trim()) return;
    try {
      await repo.addCategory(name.trim());
      setName('');
      await refreshAll();
      showToast('Category added', 'success');
    } catch {
      showToast('Could not add (maybe duplicate)', 'error');
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>Categories</Text>
        <View style={{ width: 24 }} />
      </View>
      <FlatList
        data={categories}
        keyExtractor={(c) => String(c.id)}
        numColumns={2}
        contentContainerStyle={{ padding: 16 }}
        ListHeaderComponent={
          <Card style={{ marginBottom: 12 }}>
            <Input label="Custom category" value={name} onChangeText={setName} placeholder="e.g. EV Parts" />
            <GradientButton title="Add category" onPress={add} />
          </Card>
        }
        renderItem={({ item }) => (
          <Pressable
            style={styles.card}
            onPress={() => nav.navigate('Inventory', { categoryId: item.id })}
            onLongPress={async () => {
              if (item.is_custom) {
                await repo.deleteCategory(item.id);
                await refreshAll();
                showToast('Custom category removed', 'success');
              }
            }}
          >
            <View style={[styles.icon, { backgroundColor: item.color + '22' }]}>
              <Ionicons name={(item.icon as any) || 'cube'} size={22} color={item.color} />
            </View>
            <Text style={styles.name}>{item.name}</Text>
            <Text style={styles.count}>{counts[item.id] || 0} items</Text>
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
  card: {
    flex: 1,
    margin: 6,
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    padding: 14,
    minHeight: 110,
  },
  icon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
  name: { color: colors.text, fontWeight: '800' },
  count: { color: colors.textMuted, fontSize: 11, marginTop: 4 },
});
