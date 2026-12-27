import React from 'react';
import { View, Text, Pressable, StyleSheet, Platform } from 'react-native';
import { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, gradients, shadows } from '../lib/theme';
import { useApp } from '../context/AppContext';

const tabs: Array<{
  name: string;
  labelKey: 'home' | 'inventory' | 'scan' | 'invoices' | 'more';
  icon: keyof typeof Ionicons.glyphMap;
  iconActive: keyof typeof Ionicons.glyphMap;
  center?: boolean;
}> = [
  { name: 'Home', labelKey: 'home', icon: 'home-outline', iconActive: 'home' },
  { name: 'Inventory', labelKey: 'inventory', icon: 'cube-outline', iconActive: 'cube' },
  { name: 'ScanTab', labelKey: 'scan', icon: 'qr-code-outline', iconActive: 'qr-code', center: true },
  { name: 'Invoices', labelKey: 'invoices', icon: 'document-text-outline', iconActive: 'document-text' },
  { name: 'More', labelKey: 'more', icon: 'menu-outline', iconActive: 'menu' },
];

export function CustomTabBar({ state, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const { tr } = useApp();
  const bottom = Math.max(insets.bottom, 8);

  return (
    <View style={[styles.wrap, { paddingBottom: bottom }]}>
      <View style={styles.bar}>
        {tabs.map((tab, index) => {
          const route = state.routes.find((r) => r.name === tab.name) || state.routes[index];
          const isFocused = state.index === state.routes.findIndex((r) => r.name === tab.name);

          if (tab.center) {
            return (
              <Pressable
                key={tab.name}
                onPress={() => navigation.navigate('ScanTab')}
                style={styles.centerWrap}
              >
                <LinearGradient colors={[...gradients.hero]} style={[styles.centerBtn, shadows.fab]}>
                  <Ionicons name="qr-code" size={26} color="#fff" />
                </LinearGradient>
              </Pressable>
            );
          }

          return (
            <Pressable
              key={tab.name}
              onPress={() => navigation.navigate(route.name)}
              style={styles.item}
              accessibilityRole="button"
            >
              <Ionicons
                name={isFocused ? tab.iconActive : tab.icon}
                size={22}
                color={isFocused ? colors.amber : colors.textMuted}
              />
              <Text style={[styles.label, isFocused && styles.labelActive]}>{tr(tab.labelKey)}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    backgroundColor: colors.bgElevated,
    borderTopWidth: 1,
    borderTopColor: colors.cardBorder,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
    paddingTop: 8,
    minHeight: 58,
  },
  item: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    paddingBottom: 4,
    minHeight: 48,
  },
  label: {
    fontSize: 10,
    color: colors.textMuted,
    fontWeight: '600',
  },
  labelActive: {
    color: colors.amber,
  },
  centerWrap: {
    width: 72,
    alignItems: 'center',
    marginTop: -28,
  },
  centerBtn: {
    width: 58,
    height: 58,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
    borderColor: colors.bg,
  },
});
