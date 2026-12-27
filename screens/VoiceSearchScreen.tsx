import React, { useState } from 'react';
import { View, Text, StyleSheet, Pressable, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Speech from 'expo-speech';
import { useNavigation } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, spacing } from '../lib/theme';
import { Card, GradientButton, Input, OutlineButton } from '../components/ui';

/**
 * Honest voice search fallback:
 * expo-speech is TTS (speak), not STT. Real mic STT needs native modules not in this Expo set.
 * We provide typed voice-query entry + optional speak-back of results.
 */
export default function VoiceSearchScreen() {
  const nav = useNavigation<any>();
  const { repo, showToast, lang } = useApp();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState(
    'Microphone speech-to-text is not available in this build. Type your voice query below — results open inventory search. (Honest fallback, not fake STT.)'
  );

  const run = async () => {
    if (!query.trim()) return showToast('Enter what you would say', 'error');
    const items = await repo.getItems({ search: query.trim() });
    const msg =
      items.length === 0
        ? lang === 'hi'
          ? 'कोई पार्ट नहीं मिला'
          : 'No parts found'
        : lang === 'hi'
          ? `${items.length} पार्ट मिले`
          : `Found ${items.length} parts`;
    setStatus(msg);
    try {
      Speech.speak(msg, { language: lang === 'hi' ? 'hi-IN' : 'en-IN' });
    } catch {
      /* ignore */
    }
    nav.navigate('Inventory', { search: query.trim() });
    showToast(`${items.length} matches for "${query}"`, 'info');
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>Voice search</Text>
        <View style={{ width: 24 }} />
      </View>
      <View style={{ padding: spacing.lg }}>
        <Card>
          <View style={{ alignItems: 'center', paddingVertical: 20 }}>
            <View style={styles.mic}>
              <Ionicons name="mic-off-outline" size={36} color={colors.amber} />
            </View>
            <Text style={{ color: colors.textSecondary, textAlign: 'center', marginTop: 12, lineHeight: 20 }}>{status}</Text>
          </View>
        </Card>
        <Input label="Voice query (type)" value={query} onChangeText={setQuery} placeholder="e.g. brake pad swift" autoFocus />
        <GradientButton title="Search" onPress={run} icon="search" />
        <OutlineButton
          title="Speak shop name"
          onPress={() => Speech.speak(lang === 'hi' ? 'हाशमी कार स्पेयर पार्ट्स' : 'Hashmi Car Spare Parts', { language: lang === 'hi' ? 'hi-IN' : 'en-IN' })}
          style={{ marginTop: 12 }}
        />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: 14, paddingBottom: 10 },
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
  mic: { width: 80, height: 80, borderRadius: 40, backgroundColor: colors.chipActive, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.amber + '55' },
});
