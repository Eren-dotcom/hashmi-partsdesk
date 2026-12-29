// Locations — Warehouse › Rack › Shelf › Bin tree with live part/unit counts.

import { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Chip, EmptyState, F, NBButton, NBCard, NBInput, ScreenHeader, Skeleton, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { createLocation, deleteLocation, getLocationCounts } from '../db';
import type { LocationNode } from '../types';
import { num } from '../format';

const TYPES = ['Warehouse', 'Rack', 'Shelf', 'Bin'] as const;

export function LocationsScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const [rows, setRows] = useState<Array<{ node: LocationNode; parts: number; units: number }>>([]);
  const [loaded, setLoaded] = useState(false);
  const [type, setType] = useState<string>('Rack');
  const [parentPath, setParentPath] = useState('');
  const [name, setName] = useState('');

  const load = useCallback(async () => {
    setRows(await getLocationCounts());
    setLoaded(true);
  }, []);

  useEffect(() => { void load(); }, [load, store.version]);

  const parents = rows.filter((r) => {
    const depth = r.node.path.split(' › ').length;
    const wantDepth = type === 'Warehouse' ? 0 : type === 'Rack' ? 1 : type === 'Shelf' ? 2 : 3;
    return depth === wantDepth;
  });

  const create = useCallback(async () => {
    if (!name.trim()) { store.toast('Location name needed'); return; }
    try {
      const node = await createLocation(type, name.trim(), parentPath);
      store.bump();
      setName('');
      store.toast(`Location added: ${node.path}`);
      await load();
    } catch (e:any) {
      store.toast(e?.message || 'Could not add location');
    }
  }, [type, name, parentPath, store, load]);

  const remove = useCallback((node: LocationNode, parts: number) => {
    if (parts > 0) { store.toast('Parts are stored here — move them first (Transfer)'); return; }
    Alert.alert('Delete location?', node.path, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive',
        onPress: () => void (async () => {
          await deleteLocation(node.id);
          store.bump();
          await load();
        })(),
      },
    ]);
  }, [store, load]);

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 86 }}>
      <ScreenHeader title="Locations" subtitle="Warehouse › Rack › Shelf › Bin" onBack={store.goBack} badge={<Sticker text={`${rows.length} NODES`} variant="lime" />} />
      <View style={{ paddingHorizontal: 16, gap: 10 }}>
        {!loaded ? (
          <View style={{ gap: 10 }}><Skeleton height={76} /><Skeleton height={76} /><Skeleton height={76} /></View>
        ) : rows.length === 0 ? (
          <EmptyState stickerText="0 LOCATIONS" art="generic" title="No locations yet" message="Add your godown / shop racks below. Counts here always reflect real stock." />
        ) : rows.map(({ node, parts, units }) => (
          <View key={node.id} style={{ flexDirection: 'row', gap: 8 }}>
            <Pressable
              style={{ flex: 1 }}
              onPress={() => store.navigate('Inventory', { locationPathPrefix: node.path })}
            >
              <NBCard style={{ padding: 12 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <Sticker text={node.type.toUpperCase()} variant={node.type === 'Warehouse' ? 'black' : node.type === 'Rack' ? 'lime' : node.type === 'Shelf' ? 'purple' : 'white'} />
                  <Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.muted }}>
                    {num(parts)} parts · {num(units)} pcs
                  </Text>
                </View>
                <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black, marginTop: 6 }} numberOfLines={1}>{node.name}</Text>
                <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }} numberOfLines={1}>{node.path}</Text>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.purple, marginTop: 4 }}>View parts here →</Text>
              </NBCard>
            </Pressable>
            <Pressable
              onPress={() => remove(node, parts)}
              style={{
                width: 46, borderRadius: 14, borderWidth: 1, borderColor: COLORS.borderSoft,
                backgroundColor: COLORS.red, alignItems: 'center', justifyContent: 'center', minHeight: 64,
              }}
            >
              <Text style={{ fontFamily: F.black, fontSize: 15, color: COLORS.white }}>🗑</Text>
            </Pressable>
          </View>
        ))}

        <View style={{ marginTop: 10 }}>
          <Text style={{ fontFamily: F.black, fontSize: 16, color: COLORS.black }}>Add location</Text>
          <NBCard style={{ marginTop: 8, gap: 10 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {TYPES.map((tp) => <Chip key={tp} label={tp} selected={type === tp} onPress={() => { setType(tp); setParentPath(''); }} small />)}
            </View>
            {type !== 'Warehouse' ? (
              <View style={{ gap: 6 }}>
                <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.black }}>PARENT ({type === 'Rack' ? 'Warehouse' : type === 'Shelf' ? 'Rack' : 'Shelf'})</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {parents.map((r) => (
                    <Chip key={r.node.id} label={r.node.path} selected={parentPath === r.node.path} onPress={() => setParentPath(parentPath === r.node.path ? '' : r.node.path)} small />
                  ))}
                  {parents.length === 0 ? (
                    <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
                      Create the parent {type === 'Rack' ? 'Warehouse' : type === 'Shelf' ? 'Rack' : 'Shelf'} first.
                    </Text>
                  ) : null}
                </View>
              </View>
            ) : null}
            <NBInput label="Name" value={name} onChangeText={setName} placeholder={type === 'Rack' ? 'e.g. Rack C' : type === 'Shelf' ? 'e.g. Shelf 3' : type === 'Bin' ? 'e.g. Bin 9' : 'e.g. Godown 2'} />
            <NBButton title="＋ Add location" onPress={() => void create()} />
          </NBCard>
        </View>

        <NBButton title="Move stock between locations →" variant="black" onPress={() => store.navigate('Transfer', {})} textStyle={{ color: COLORS.lime }} />
        <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted, textAlign: 'center' }}>
          Tap a location to list its parts. Counts are computed live from item locations — 0 means truly empty.
        </Text>
      </View>
    </ScrollView>
  );
}
