// More hub — every remaining module in one thumb-friendly grid.

import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { F, NBButton, NBCard, ScreenHeader, Sticker, SyncBadge } from '../components';
import { COLORS } from '../constants';
import { useStore, type RouteName } from '../store';
import { timeFmt } from '../format';

interface Tile { route: RouteName; icon: string; title: string; sub: string; bg: string; fg?: string; ownerOnly?: boolean }

const TILES: Tile[] = [
  { route: 'Invoices', icon: '▤', title: 'Invoices', sub: 'HSH bills · PDF · WhatsApp', bg: COLORS.white },
  { route: 'LowStock', icon: '⚠', title: 'Low Stock', sub: 'Reorder fast · Generate PO', bg: COLORS.white },
  { route: 'Khata', icon: '₹', title: 'Udhaar Khata', sub: 'Hisab clear = business clear', bg: COLORS.black, fg: COLORS.white },
  { route: 'Suppliers', icon: '🚚', title: 'Suppliers & PO', sub: 'Orders · receiving · scan PO', bg: COLORS.white },
  { route: 'SupplierOcr', icon: '📄', title: 'Supplier OCR', sub: 'Bill photo → stock in', bg: COLORS.white },
  { route: 'Returns', icon: '↩', title: 'Returns / Warranty', sub: 'Refund · exchange · expiry', bg: COLORS.white },
  { route: 'Locations', icon: '⌖', title: 'Locations', sub: 'Warehouse › Rack › Shelf › Bin', bg: COLORS.white },
  { route: 'Transfer', icon: '⇄', title: 'Stock Transfer', sub: 'Shop ⇄ godown moves', bg: COLORS.white },
  { route: 'BulkScan', icon: '▤', title: 'Bulk Scan', sub: 'Stack of boxes in seconds', bg: COLORS.white },
  { route: 'Labels', icon: '▦', title: 'QR Labels', sub: 'Print shelf labels + PDF', bg: COLORS.white },
  { route: 'Catalog', icon: '📚', title: 'Part Catalog', sub: 'The real offline catalogue · same data as Search', bg: COLORS.white },
  { route: 'Catalogue', icon: '⌕', title: 'Search Catalogue', sub: 'Find the right part · works offline', bg: COLORS.limeSoft },
  { route: 'Movements', icon: '≡', title: 'Stock Ledger', sub: 'Every IN / OUT recorded', bg: COLORS.white },
  { route: 'PhotoSearch', icon: '📷', title: 'Photo Search', sub: 'Label photo → catalogue match', bg: COLORS.white },
  { route: 'Garage', icon: '🚗', title: 'Vehicle Garage', sub: 'Customer cars · fitting parts', bg: COLORS.white },
  { route: 'DailyClosing', icon: '₹', title: 'Daily Closing', sub: 'Profit · cash · UPI · udhaar · PDF', bg: COLORS.black, fg: COLORS.white },
  { route: 'Business', icon: '📋', title: 'Business', sub: 'Quotations · warranty · vehicles · audit', bg: COLORS.white, fg: COLORS.black },
  { route: 'DeadStock', icon: '♻', title: 'Dead Stock', sub: '90-day no-sale · clear smart', bg: COLORS.white },
  { route: 'Earnings', icon: '▲', title: 'Earnings', sub: 'Profit · daily closing', bg: COLORS.limeSoft, ownerOnly: true },
  { route: 'Staff', icon: '🔐', title: 'Staff & PINs', sub: 'Roles hide purchase prices', bg: COLORS.white, ownerOnly: true },
  { route: 'Settings', icon: '⚙', title: 'Settings', sub: 'UPI · backend · backup', bg: COLORS.white },
];

export function MoreScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();

  const badgeState = store.syncStatus.state === 'syncing' ? 'syncing'
    : store.syncStatus.state === 'synced' ? 'synced'
    : store.syncStatus.state === 'offline' ? 'offline'
    : store.syncStatus.state === 'error' ? 'error'
    : store.syncStatus.state === 'auth-required' ? 'auth-required'
    : store.syncStatus.state === 'not-configured' ? 'not-configured'
    : 'pending';

  return (
    <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1, backgroundColor: COLORS.bg }} contentContainerStyle={{ paddingTop: insets.top + 4, paddingBottom: insets.bottom + 86 }}>
      <ScreenHeader title="More" subtitle={`${store.user?.name || ''} · ${store.isOwner ? 'Owner' : 'Staff'} role`} badge={<Sticker text="MENU" variant="lime" />} />
      <View style={{ paddingHorizontal: 16, gap: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <SyncBadge
            state={badgeState}
            pending={store.syncStatus.pending}
            onPress={() => void store.runSync(false, true).then((r) => store.toast(r?.message || 'Sync checked'))}
          />
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
            {store.syncStatus.lastSyncAt ? `last sync ${timeFmt(store.syncStatus.lastSyncAt)}` : 'no sync yet — local data is safe offline'}
          </Text>
        </View>

        {/* Backend in plain words — tap through to Settings to connect/sign in */}
        <NBCard style={{ gap: 6 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>BACKEND · CLOUD BACKUP</Text>
            <Pressable onPress={() => store.navigate('Settings', {})}><Text style={{ fontFamily: F.bodyBlack, fontSize: 12, color: COLORS.purple }}>Open →</Text></Pressable>
          </View>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>
            {store.syncStatus.state === 'synced' ? '✓ Connected — backup is on'
              : store.syncStatus.state === 'syncing' ? 'Syncing now…'
              : store.syncStatus.state === 'error' ? `Sync error — ${store.syncStatus.message || store.syncStatus.lastError || 'open Settings to check the connection'}`
              : store.syncStatus.state === 'auth-required' ? 'Backend set up — sign in to turn on backup'
              : 'Not connected — everything is saved on this phone only'}
          </Text>
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
            {store.syncStatus.pending > 0
              ? `${store.syncStatus.pending} change(s) waiting to upload — safe on this phone meanwhile.`
              : 'No changes waiting to upload.'}
            {store.syncStatus.lastSyncAt ? ` Last sync ${timeFmt(store.syncStatus.lastSyncAt)}.` : ' No sync yet.'}
            {' '}Tap Open to connect, sign in, or sync now.
          </Text>
          {store.syncStatus.state === 'error' ? (
            <NBButton title="⟳ Retry sync" variant="black" onPress={() => void store.runSync(false, true).then((r) => store.toast(r?.message || 'Sync checked'))} />
          ) : null}
        </NBCard>

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          {TILES.map((t) => (
            <Pressable
              key={t.route + t.title}
              onPress={() => {
                if (t.ownerOnly && !store.isOwner) {
                  store.toast('Owner only — staff role hides earnings & purchase prices');
                  return;
                }
                store.navigate(t.route, {});
              }}
              style={{
                flexBasis: '48%', flexGrow: 1, minWidth: 0, minHeight: 98, borderWidth: 1, borderColor: COLORS.borderSoft, borderRadius: 16,
                backgroundColor: t.bg, padding: 14, justifyContent: 'space-between',
              }}
            >
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <Text style={{ fontFamily: F.black, fontSize: 22, color: t.fg || COLORS.black }}>{t.icon}</Text>
                {t.ownerOnly ? <Sticker text={store.isOwner ? 'OWNER ✓' : 'OWNER 🔒'} variant={store.isOwner ? 'black' : 'purple'} /> : null}
              </View>
              <View>
                <Text style={{ fontFamily: F.black, fontSize: 15, color: t.fg || COLORS.black, flexShrink: 1 }} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.75}>{t.title}</Text>
                <Text style={{ fontFamily: F.body, fontSize: 11, color: t.fg || COLORS.muted }} numberOfLines={2}>{t.sub}</Text>
              </View>
            </Pressable>
          ))}
        </View>

        <NBCard style={{ gap: 8 }}>
          <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.8 }}>APP ROLE — NO PIN NEEDED TO OPEN</Text>
          <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.muted }}>
            {store.isOwner
              ? 'Owner view: purchase prices and earnings are visible. Switch to Staff view to hide purchase prices on this phone.'
              : `Staff view (${store.user?.name || 'Staff'}): purchase prices are hidden. Staff PINs are set in Staff & PINs above.`}
          </Text>
          {store.isOwner ? (
            <NBButton title="Switch to Staff view →" variant="white" onPress={() => store.navigate('Staff', {})} />
          ) : (
            <NBButton title="Back to Owner view" variant="lime" onPress={() => { store.switchToOwner(); store.toast('Owner view ✓'); }} />
          )}
        </NBCard>
        <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, textAlign: 'center', letterSpacing: 1 }}>
          HASHMI · STOCK. SCAN. SELL. SORTED. · v1.2.1
        </Text>
      </View>
    </ScrollView>
  );
}
