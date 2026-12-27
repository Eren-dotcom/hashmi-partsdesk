import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, Pressable, Platform, Share } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { useNavigation } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { colors, spacing } from '../lib/theme';
import { Card, ConfirmModal, GradientButton, OutlineButton } from '../components/ui';

export default function BackupScreen() {
  const nav = useNavigation<any>();
  const { exportBackup, importBackup, exportCsv, clearData, showToast, refreshAll } = useApp();
  const [confirmClear, setConfirmClear] = useState(false);
  const [busy, setBusy] = useState(false);

  const doExport = async () => {
    setBusy(true);
    try {
      const data = await exportBackup();
      const json = JSON.stringify(data, null, 2);
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `hashmi-backup-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
      } else {
        await Share.share({ message: json, title: 'hashmi-backup.json' });
      }
      showToast('Backup exported', 'success');
    } catch (e: any) {
      showToast(e?.message || 'Export failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  const doCsv = async () => {
    try {
      const csv = await exportCsv();
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        const blob = new Blob([csv], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'hashmi-inventory.csv';
        a.click();
        URL.revokeObjectURL(url);
      } else {
        await Share.share({ message: csv, title: 'hashmi-inventory.csv' });
      }
      showToast('CSV exported', 'success');
    } catch (e: any) {
      showToast(e?.message || 'CSV failed', 'error');
    }
  };

  const doImport = async () => {
    try {
      if (Platform.OS === 'web') {
        // Web file input
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'application/json,.json';
        input.onchange = async () => {
          const file = input.files?.[0];
          if (!file) return;
          const text = await file.text();
          const data = JSON.parse(text);
          await importBackup(data);
          showToast('Backup restored', 'success');
          await refreshAll();
        };
        input.click();
        return;
      }
      const res = await DocumentPicker.getDocumentAsync({ type: 'application/json', copyToCacheDirectory: true });
      if (res.canceled || !res.assets?.[0]) return;
      const asset = res.assets[0];
      let text = '';
      try {
        const FileSystem = require('expo-file-system/legacy');
        text = await FileSystem.readAsStringAsync(asset.uri);
      } catch {
        const resp = await fetch(asset.uri);
        text = await resp.text();
      }
      const data = JSON.parse(text);
      await importBackup(data);
      showToast('Backup restored', 'success');
      await refreshAll();
    } catch (e: any) {
      showToast(e?.message || 'Import failed', 'error');
    }
  };

  const onClear = async () => {
    setConfirmClear(false);
    await clearData();
    showToast('All data cleared — empty shop', 'success');
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Pressable onPress={() => nav.goBack()}><Ionicons name="arrow-back" size={24} color={colors.text} /></Pressable>
        <Text style={styles.title}>Backup & Data</Text>
        <View style={{ width: 24 }} />
      </View>
      <ScrollView contentContainerStyle={{ padding: spacing.lg }}>
        <Card>
          <Text style={styles.h}>Offline backup</Text>
          <Text style={styles.p}>
            Export full JSON (all tables) or inventory CSV. Import restores data on this device.
            Google Drive sync is not bundled — use your own share/drive after export. Never fake cloud sync.
          </Text>
          <Text style={[styles.p, { marginTop: 10 }]}>
            Source ZIP (app.json + eas.json, APK-ready): hashmi-source.zip ships with the project root for download/build.
          </Text>
        </Card>
        <GradientButton title={busy ? 'Exporting…' : 'Export full JSON backup'} onPress={doExport} disabled={busy} icon="cloud-upload" style={{ marginTop: 16 }} />
        <OutlineButton title="Export inventory CSV" onPress={doCsv} icon="grid-outline" style={{ marginTop: 12 }} />
        <OutlineButton title="Import JSON backup" onPress={doImport} icon="cloud-download" style={{ marginTop: 12 }} />
        <OutlineButton title="Clear ALL data" onPress={() => setConfirmClear(true)} icon="trash" color={colors.red} style={{ marginTop: 24 }} />
      </ScrollView>

      <ConfirmModal
        visible={confirmClear}
        title="Clear all data?"
        message="Deletes items, invoices, customers, suppliers, movements. Categories reset to defaults. This cannot be undone."
        danger
        confirmText="Clear everything"
        onCancel={() => setConfirmClear(false)}
        onConfirm={onClear}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: 14, paddingBottom: 10 },
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
  h: { color: colors.text, fontWeight: '800', fontSize: 16 },
  p: { color: colors.textSecondary, marginTop: 8, lineHeight: 20, fontSize: 13 },
});
