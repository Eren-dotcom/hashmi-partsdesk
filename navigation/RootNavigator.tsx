import React from 'react';
import { NavigationContainer, DarkTheme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { colors } from '../lib/theme';
import { CustomTabBar } from '../components/CustomTabBar';

import HomeScreen from '../screens/HomeScreen';
import InventoryScreen from '../screens/InventoryScreen';
import InvoicesScreen from '../screens/InvoicesScreen';
import MoreScreen from '../screens/MoreScreen';
import ScanScreen from '../screens/ScanScreen';
import AddItemScreen from '../screens/AddItemScreen';
import ItemDetailScreen from '../screens/ItemDetailScreen';
import NewInvoiceScreen from '../screens/NewInvoiceScreen';
import InvoiceDetailScreen from '../screens/InvoiceDetailScreen';
import CustomersScreen from '../screens/CustomersScreen';
import SuppliersScreen from '../screens/SuppliersScreen';
import PurchaseOrdersScreen from '../screens/PurchaseOrdersScreen';
import EarningsScreen from '../screens/EarningsScreen';
import SettingsScreen from '../screens/SettingsScreen';
import BackupScreen from '../screens/BackupScreen';
import ReturnsScreen from '../screens/ReturnsScreen';
import TransferScreen from '../screens/TransferScreen';
import LocationsScreen from '../screens/LocationsScreen';
import BatchLabelsScreen from '../screens/BatchLabelsScreen';
import LowStockScreen from '../screens/LowStockScreen';
import CategoriesScreen from '../screens/CategoriesScreen';
import FitmentSearchScreen from '../screens/FitmentSearchScreen';
import SupplierInvoiceScreen from '../screens/SupplierInvoiceScreen';
import DailyClosingScreen from '../screens/DailyClosingScreen';
import ReportsScreen from '../screens/ReportsScreen';
import VoiceSearchScreen from '../screens/VoiceSearchScreen';
import PinSetupScreen from '../screens/PinSetupScreen';

const Tab = createBottomTabNavigator();
const Stack = createNativeStackNavigator();

const navTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: colors.bg,
    card: colors.bgElevated,
    text: colors.text,
    border: colors.cardBorder,
    primary: colors.amber,
  },
};

function ScanPlaceholder() {
  return null;
}

function MainTabs() {
  return (
    <Tab.Navigator
      tabBar={(props) => <CustomTabBar {...props} />}
      screenOptions={{ headerShown: false }}
    >
      <Tab.Screen name="Home" component={HomeScreen} />
      <Tab.Screen name="Inventory" component={InventoryScreen} />
      <Tab.Screen
        name="ScanTab"
        component={ScanPlaceholder}
        listeners={({ navigation }) => ({
          tabPress: (e) => {
            e.preventDefault();
            navigation.navigate('ScanModal');
          },
        })}
      />
      <Tab.Screen name="Invoices" component={InvoicesScreen} />
      <Tab.Screen name="More" component={MoreScreen} />
    </Tab.Navigator>
  );
}

export default function RootNavigator() {
  return (
    <NavigationContainer theme={navTheme}>
      <Stack.Navigator
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.bg },
          animation: 'slide_from_right',
        }}
      >
        <Stack.Screen name="MainTabs" component={MainTabs} />
        <Stack.Screen
          name="ScanModal"
          component={ScanScreen}
          options={{ presentation: 'fullScreenModal', animation: 'fade_from_bottom' }}
        />
        <Stack.Screen name="AddItem" component={AddItemScreen} />
        <Stack.Screen name="ItemDetail" component={ItemDetailScreen} />
        <Stack.Screen name="NewInvoice" component={NewInvoiceScreen} />
        <Stack.Screen name="InvoiceDetail" component={InvoiceDetailScreen} />
        <Stack.Screen name="Customers" component={CustomersScreen} />
        <Stack.Screen name="Suppliers" component={SuppliersScreen} />
        <Stack.Screen name="PurchaseOrders" component={PurchaseOrdersScreen} />
        <Stack.Screen name="Earnings" component={EarningsScreen} />
        <Stack.Screen name="Settings" component={SettingsScreen} />
        <Stack.Screen name="Backup" component={BackupScreen} />
        <Stack.Screen name="Returns" component={ReturnsScreen} />
        <Stack.Screen name="Transfer" component={TransferScreen} />
        <Stack.Screen name="Locations" component={LocationsScreen} />
        <Stack.Screen name="BatchLabels" component={BatchLabelsScreen} />
        <Stack.Screen name="LowStock" component={LowStockScreen} />
        <Stack.Screen name="Categories" component={CategoriesScreen} />
        <Stack.Screen name="FitmentSearch" component={FitmentSearchScreen} />
        <Stack.Screen name="SupplierInvoice" component={SupplierInvoiceScreen} />
        <Stack.Screen name="DailyClosing" component={DailyClosingScreen} />
        <Stack.Screen name="Reports" component={ReportsScreen} />
        <Stack.Screen name="VoiceSearch" component={VoiceSearchScreen} />
        <Stack.Screen name="PinSetup" component={PinSetupScreen} />
      </Stack.Navigator>
    </NavigationContainer>
  );
}
