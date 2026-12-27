import React from 'react';
import { View, ActivityIndicator, StyleSheet, StatusBar as RNStatusBar } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import Ionicons from '@expo/vector-icons/Ionicons';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppProvider, useApp } from './context/AppContext';
import RootNavigator from './navigation/RootNavigator';
import PinScreen from './screens/PinScreen';
import { Toast } from './components/ui';
import { colors } from './lib/theme';

function Root() {
  const { ready, pinReady, toast, hideToast } = useApp();

  if (!ready && !pinReady) {
    return (
      <View style={styles.boot}>
        <ActivityIndicator size="large" color={colors.amber} />
      </View>
    );
  }

  if (pinReady) {
    return (
      <>
        <PinScreen />
        <Toast message={toast.message} type={toast.type} visible={toast.visible} onHide={hideToast} />
      </>
    );
  }

  return (
    <>
      <RootNavigator />
      <Toast message={toast.message} type={toast.type} visible={toast.visible} onHide={hideToast} />
    </>
  );
}

export default function App() {
  const [fontsLoaded] = useFonts({
    ...Ionicons.font,
  });

  if (!fontsLoaded) {
    return (
      <View style={styles.boot}>
        <ActivityIndicator size="large" color={colors.amber} />
      </View>
    );
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <AppProvider>
          <StatusBar style="light" />
          <RNStatusBar barStyle="light-content" backgroundColor={colors.bg} />
          <Root />
        </AppProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  boot: {
    flex: 1,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
