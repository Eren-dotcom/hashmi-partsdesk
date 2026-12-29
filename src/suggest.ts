// ── Sunny suggestions: explainable, additive recommendations (v1.2.1+) ──────
// Suggestions are ADDITIVE by contract: they never remove, reorder or hide a
// search result, an exact match or a bill line. They are ranked by real local
// signals only (catalogue category/brand/vehicle affinity, this phone's sales
// history, record completeness) and every suggestion carries a plain-language
// reason. No fabricated "AI recommends".

import { canonicalCategory, canonicalBrand, recordCompleteness } from './catalogueTaxonomy';

export type SuggestContext = 'search' | 'detail' | 'billing';

export interface SuggestCandidate {
  id: string;
  name: string;
  brand?: string;
  category?: string;
  oem?: string;
  partNumber?: string;
  price?: number;
  imageUrl?: string;
  fitmentText?: string;
  fitModels?: string[];
  /** How many times this part was sold/used on this phone (local signal). */
  popularity?: number;
}

export interface SuggestSeed {
  id?: string;
  name?: string;
  brand?: string;
  category?: string;
  fitModels?: string[];
  vehicleModel?: string;
}

export interface Suggestion {
  id: string;
  name: string;
  reason: string;
  score: number;
  /** Never a hard claim: 'same category', 'often sold together', … */
  kind: 'same-category' | 'same-vehicle' | 'same-brand' | 'frequent' | 'completeness';
}

export const SUGGEST_LIMIT = 6;

/** Categories that make sense together for a workshop job. */
export const COMPLEMENTARY_CATEGORIES: Record<string, string[]> = {
  Brakes: ['Brakes', 'Suspension & Steering', 'Oils & Fluids'],
  Filters: ['Filters', 'Oils & Fluids', 'Engine'],
  Engine: ['Engine', 'Filters', 'Belts, Hoses & Pulleys', 'Oils & Fluids'],
  'Suspension & Steering': ['Suspension & Steering', 'Tyres, Wheels & Bearings'],
  'Transmission & Clutch': ['Transmission & Clutch', 'Oils & Fluids'],
  'Electrical & Battery': ['Electrical & Battery', 'Lighting'],
  Lighting: ['Lighting', 'Electrical & Battery'],
  Cooling: ['Cooling', 'Belts, Hoses & Pulleys', 'Oils & Fluids'],
  'Air Conditioning': ['Air Conditioning', 'Filters', 'Cooling'],
  'Fuel System': ['Fuel System', 'Filters'],
  Exhaust: ['Exhaust', 'Belts, Hoses & Pulleys'],
  'Oils & Fluids': ['Oils & Fluids', 'Filters'],
};

export function complementaryCategories(category: string): string[] {
  const canon = canonicalCategory(category);
  return COMPLEMENTARY_CATEGORIES[canon] || [canon];
}

/**
 * Rank suggestions for a context. `excludeIds` are the parts already shown /
 * already on the bill — they are never suggested back, and nothing is ever
 * removed from the caller's own list.
 */
export function suggestParts(input: {
  context: SuggestContext;
  seeds?: SuggestSeed[];
  candidates: SuggestCandidate[];
  excludeIds?: string[];
  limit?: number;
}): Suggestion[] {
  const seeds = (input.seeds || []).filter(Boolean);
  const exclude = new Set(input.excludeIds || []);
  seeds.forEach((s) => { if (s.id) exclude.add(s.id); });
  const limit = Math.max(1, Math.min(20, input.limit ?? SUGGEST_LIMIT));

  const seedCats = new Set(seeds.map((s) => canonicalCategory(s.category || s.name || '')));
  const wantCats = new Set<string>();
  for (const c of seedCats) complementaryCategories(c).forEach((x) => wantCats.add(x));
  const seedModels = new Set<string>();
  seeds.forEach((s) => {
    (s.fitModels || []).forEach((m) => seedModels.add(m.toLowerCase()));
    if (s.vehicleModel) seedModels.add(s.vehicleModel.toLowerCase());
  });
  const seedBrands = new Set(seeds.map((s) => canonicalBrand(s.brand || '').toLowerCase()).filter(Boolean));

  const scored: Suggestion[] = [];
  for (const c of input.candidates) {
    if (!c.id || exclude.has(c.id)) continue;
    const cat = canonicalCategory(c.category || '');
    const brand = canonicalBrand(c.brand || '').toLowerCase();
    const models = (c.fitModels || []).map((m) => m.toLowerCase());
    let score = 0;
    let kind: Suggestion['kind'] = 'completeness';
    let reason = '';

    if (seedModels.size && models.some((m) => seedModels.has(m))) {
      score += 60;
      kind = 'same-vehicle';
      reason = 'Fits the same vehicle';
    }
    if (wantCats.has(cat)) {
      score += 30;
      if (!reason) { kind = 'same-category'; reason = `Same job — ${cat}`; }
    }
    if (seedBrands.size && brand && seedBrands.has(brand)) {
      score += 10;
      if (!reason) { kind = 'same-brand'; reason = `Same brand — ${canonicalBrand(c.brand || '')}`; }
    }
    const pop = Math.max(0, Math.floor(c.popularity || 0));
    if (pop > 0) {
      score += Math.min(20, pop * 2);
      if (!reason) { kind = 'frequent'; reason = `Sold ${pop}× at your shop`; }
    }
    if (!score) continue;
    // Completeness only separates otherwise-equal suggestions.
    score += Math.round(recordCompleteness({ oem: c.oem, partNumber: c.partNumber, brand: c.brand, price: c.price, category: c.category, imageUrl: c.imageUrl, fitmentText: c.fitmentText, fitModels: c.fitModels, name: c.name }) * 10);
    scored.push({ id: c.id, name: c.name, reason, score, kind });
  }

  return scored
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/** Billing add-ons: only parts that are NOT already on the bill. */
export function billingAddOns(lines: Array<{ itemId?: string; name?: string; category?: string }>, candidates: SuggestCandidate[], limit = 3): Suggestion[] {
  const excludeIds = lines.map((l) => l.itemId || '').filter(Boolean);
  return suggestParts({
    context: 'billing',
    seeds: lines.map((l) => ({ category: l.category, name: l.name })),
    candidates,
    excludeIds,
    limit,
  });
}

/** Truthful empty state — never a fake suggestion. */
export const NO_SUGGESTIONS_TEXT = 'No add-on suggestions yet — they appear as you bill more parts.';
