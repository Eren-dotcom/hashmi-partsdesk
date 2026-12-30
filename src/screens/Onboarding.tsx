// First-run onboarding — 3 Minimal Premium slides, skippable, shown once.
// Persisted via the `onboarding_seen` setting (store.completeOnboarding).

import { useState } from 'react';
import { Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { layoutFor } from '../layout';
import { F, NBButton, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { OnboardingArt } from '../art';

const SLIDES = [
  {
    sticker: 'STEP 1 · SCAN',
    title: 'Stock. Scan.',
    body: 'Point the camera at any barcode or QR. Hashmi reads the part number and moves stock IN or OUT in one tap — no typing, no register book.',
  },
  {
    sticker: 'STEP 2 · BILL',
    title: 'Sell. Sorted.',
    body: 'Build the bill by scanning or searching. Totals stay plain — price × qty − discount — and the invoice goes out as PDF, WhatsApp, or a UPI pay-QR.',
  },
  {
    sticker: 'STEP 3 · HISAB',
    title: 'Khata, handled.',
    body: 'Udhaar stays customer-wise, low stock raises purchase orders, and earnings stay in Owner view (Staff view hides purchase prices). Everything works offline first.',
  },
];

export function OnboardingScreen() {
  const store = useStore();
  const insets = useSafeAreaInsets();
  const win = useWindowDimensions();
  const metrics = layoutFor(win.width, win.height);
  const [index, setIndex] = useState(0);
  const slide = SLIDES[index];
  const last = index === SLIDES.length - 1;

  const finish = () => { void store.completeOnboarding(); };

  return (
    // v1.3.1: this was a fixed column, so on a 360×640 phone the headline and
    // the NEXT button were cut off. It scrolls now, and the art size follows the
    // window instead of a hardcoded 230.
    <ScrollView
      style={{ flex: 1, backgroundColor: COLORS.bg }}
      contentContainerStyle={{
        flexGrow: 1, paddingTop: insets.top + 14, paddingBottom: insets.bottom + 18, paddingHorizontal: 18,
      }}
      showsVerticalScrollIndicator={false}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Sticker text="HASHMI" variant="lime" />
        {!last ? (
          <NBButton title="SKIP →" variant="white" small onPress={finish} style={{ paddingHorizontal: 14 }} textStyle={{ fontSize: 13 }} />
        ) : <View style={{ width: 44 }} />}
      </View>

      <View style={{
        flex: 1, marginTop: 18, backgroundColor: COLORS.white, borderWidth: 1, borderColor: COLORS.borderSoft,
        borderRadius: 16, padding: 20, alignItems: 'center', justifyContent: 'center', gap: 14,
        }}>
        <Sticker text={slide.sticker} variant="purple" />
        <OnboardingArt index={index} size={metrics.artSize} />
        <Text numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.75}
          style={{ fontFamily: F.black, fontSize: metrics.narrow ? 24 : 30, color: COLORS.black, textAlign: 'center', flexShrink: 1 }}>
          {slide.title}
        </Text>
        <Text style={{ fontFamily: F.body, fontSize: metrics.narrow ? 14 : 15, color: COLORS.muted, textAlign: 'center', lineHeight: 21, paddingHorizontal: 6, flexShrink: 1 }}>
          {slide.body}
        </Text>
      </View>

      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 8, marginTop: 18, marginBottom: 14 }}>
        {SLIDES.map((_, i) => (
          <View
            key={i}
            style={{
              width: i === index ? 34 : 16, height: 16, borderRadius: 5, borderWidth: 1, borderColor: COLORS.borderSoft,
              backgroundColor: i === index ? COLORS.lime : COLORS.white,
            }}
          />
        ))}
      </View>

      <NBButton
        title={last ? 'GET STARTED ✓' : 'NEXT →'}
        onPress={() => { if (last) finish(); else setIndex((v) => v + 1); }}
        style={{ minHeight: 58 }}
        textStyle={{ fontSize: 17 }}
      />
      <Text style={{ fontFamily: F.bodyBold, fontSize: 11, color: COLORS.muted, textAlign: 'center', marginTop: 10 }}>
        Stock • Scan • Sell • Sorted · Works fully offline
      </Text>
    </ScrollView>
  );
}
