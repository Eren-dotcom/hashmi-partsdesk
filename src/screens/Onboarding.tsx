// First-run onboarding — 3 neo-brutalist slides, skippable, shown once.
// Persisted via the `onboarding_seen` setting (store.completeOnboarding).

import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { F, NBButton, Sticker } from '../components';
import { COLORS } from '../constants';
import { useStore } from '../store';
import { Halftone, OnboardingArt } from '../art';

const SLIDES = [
  {
    sticker: 'STEP 1 · SCAN',
    title: 'Stock. Scan.',
    body: 'Point the camera at any barcode or QR. Hashmi reads the part number and moves stock IN or OUT in one tap — no typing, no register book.',
  },
  {
    sticker: 'STEP 2 · BILL',
    title: 'Sell. Sorted.',
    body: 'Build the bill by scanning or searching. GST splits itself (CGST+SGST or IGST), and the invoice goes out as PDF, WhatsApp, or a UPI pay-QR.',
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
  const [index, setIndex] = useState(0);
  const slide = SLIDES[index];
  const last = index === SLIDES.length - 1;

  const finish = () => { void store.completeOnboarding(); };

  return (
    <View style={{ flex: 1, backgroundColor: COLORS.bg, paddingTop: insets.top + 14, paddingBottom: insets.bottom + 18, paddingHorizontal: 18 }}>
      <View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0 }}>
        <Halftone width={150} height={120} spacing={14} maxR={4} opacity={0.45} />
      </View>

      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <Sticker text="HASHMI" variant="lime" />
        {!last ? (
          <Pressable
            onPress={finish}
            style={{
              minHeight: 44, paddingHorizontal: 14, borderRadius: 11, borderWidth: 3, borderColor: COLORS.black,
              backgroundColor: COLORS.white, alignItems: 'center', justifyContent: 'center',
              shadowColor: COLORS.black, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 2,
            }}
          >
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 13, color: COLORS.black }}>SKIP →</Text>
          </Pressable>
        ) : <View style={{ width: 44 }} />}
      </View>

      <View style={{
        flex: 1, marginTop: 18, backgroundColor: COLORS.white, borderWidth: 3, borderColor: COLORS.black,
        borderRadius: 20, padding: 20, alignItems: 'center', justifyContent: 'center', gap: 14,
        shadowColor: COLORS.black, shadowOffset: { width: 5, height: 5 }, shadowOpacity: 1, shadowRadius: 0, elevation: 4,
      }}>
        <Sticker text={slide.sticker} variant="purple" />
        <OnboardingArt index={index} size={230} />
        <Text style={{ fontFamily: F.black, fontSize: 30, color: COLORS.black, textAlign: 'center' }}>{slide.title}</Text>
        <Text style={{ fontFamily: F.body, fontSize: 15, color: COLORS.muted, textAlign: 'center', lineHeight: 22, paddingHorizontal: 6 }}>
          {slide.body}
        </Text>
      </View>

      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 8, marginTop: 18, marginBottom: 14 }}>
        {SLIDES.map((_, i) => (
          <View
            key={i}
            style={{
              width: i === index ? 34 : 16, height: 16, borderRadius: 5, borderWidth: 3, borderColor: COLORS.black,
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
        Stock. Scan. Sell. Sorted. · Works fully offline
      </Text>
    </View>
  );
}
