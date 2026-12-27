import NetInfo from '@react-native-community/netinfo';

export interface SearchResult {
  id: string;
  name: string;
  brand?: string;
  category?: string;
  oem?: string;
  fitment?: string;
  image?: string;
  source: string;
  url?: string;
}

const TIMEOUT_MS = 12000;

async function fetchWithTimeout(url: string, ms = TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'HashmiInventory/1.0 (Expo)',
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function checkOnline(): Promise<boolean> {
  try {
    const state = await NetInfo.fetch();
    return !!(state.isConnected && state.isInternetReachable !== false);
  } catch {
    return true; // allow attempt
  }
}

/**
 * Real internet search via OpenFoodFacts-style open APIs is not ideal for auto parts.
 * We use Wikipedia OpenSearch + DuckDuckGo Instant Answer + optional Openverse images.
 * Never invent results — only return what APIs provide.
 */
export async function searchPartOnline(query: string): Promise<{
  results: SearchResult[];
  error?: string;
  offline?: boolean;
}> {
  const q = (query || '').trim();
  if (!q) return { results: [], error: 'Enter a code, OEM or part name' };

  const online = await checkOnline();
  if (!online) {
    return { results: [], offline: true, error: 'You are offline. Connect to search the internet.' };
  }

  const results: SearchResult[] = [];
  const errors: string[] = [];

  // 1) Wikipedia opensearch (real)
  try {
    const wikiQ = encodeURIComponent(`${q} automotive OR car OR auto part`);
    const wikiUrl = `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(q)}&limit=8&namespace=0&format=json&origin=*`;
    const res = await fetchWithTimeout(wikiUrl);
    if (res.ok) {
      const data = await res.json();
      const titles: string[] = data[1] || [];
      const descs: string[] = data[2] || [];
      const urls: string[] = data[3] || [];
      titles.forEach((title, i) => {
        results.push({
          id: `wiki-${i}-${title}`,
          name: title,
          fitment: descs[i] || '',
          source: 'Wikipedia',
          url: urls[i],
          category: guessCategory(title + ' ' + (descs[i] || '')),
          brand: guessBrand(title),
        });
      });
    }
  } catch (e: any) {
    errors.push(e?.name === 'AbortError' ? 'Wikipedia timed out' : 'Wikipedia unavailable');
  }

  // 2) DuckDuckGo Instant Answer (real, no key)
  try {
    const ddgUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(q + ' auto spare part')}&format=json&no_redirect=1&no_html=1`;
    const res = await fetchWithTimeout(ddgUrl);
    if (res.ok) {
      const data = await res.json();
      if (data.Heading) {
        results.push({
          id: `ddg-main-${data.Heading}`,
          name: data.Heading,
          fitment: (data.AbstractText || '').slice(0, 200),
          image: data.Image || undefined,
          source: 'DuckDuckGo',
          url: data.AbstractURL,
          category: guessCategory(data.Heading + ' ' + (data.AbstractText || '')),
          brand: guessBrand(data.Heading),
          oem: extractOem(q),
        });
      }
      const related = data.RelatedTopics || [];
      for (let i = 0; i < Math.min(related.length, 6); i++) {
        const t = related[i];
        if (t.Text) {
          const name = t.Text.split(' - ')[0] || t.Text;
          results.push({
            id: `ddg-rel-${i}`,
            name: name.slice(0, 120),
            fitment: t.Text.slice(0, 200),
            source: 'DuckDuckGo',
            url: t.FirstURL,
            category: guessCategory(t.Text),
            brand: guessBrand(name),
            oem: extractOem(q),
          });
        } else if (t.Topics) {
          for (const sub of t.Topics.slice(0, 2)) {
            if (sub.Text) {
              results.push({
                id: `ddg-sub-${i}-${sub.Text.slice(0, 20)}`,
                name: (sub.Text.split(' - ')[0] || sub.Text).slice(0, 120),
                fitment: sub.Text.slice(0, 200),
                source: 'DuckDuckGo',
                url: sub.FirstURL,
                category: guessCategory(sub.Text),
              });
            }
          }
        }
      }
    }
  } catch (e: any) {
    errors.push(e?.name === 'AbortError' ? 'Search timed out' : 'DuckDuckGo unavailable');
  }

  // Deduplicate by name
  const seen = new Set<string>();
  const unique = results.filter((r) => {
    const k = r.name.toLowerCase().trim();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  if (!unique.length) {
    return {
      results: [],
      error: errors.length
        ? errors.join('. ') + '. No results found for this query.'
        : 'No results found. Try a different OEM, SKU or part name.',
    };
  }

  return { results: unique.slice(0, 15) };
}

function guessCategory(text: string): string | undefined {
  const t = text.toLowerCase();
  const map: Array<[RegExp, string]> = [
    [/brake|pad|disc|caliper|rotor/, 'Brake'],
    [/filter|oil filter|air filter|cabin/, 'Filters'],
    [/shock|strut|spring|suspension|arm/, 'Suspension'],
    [/battery|alternator|starter|fuse|relay|wiring/, 'Electrical'],
    [/clutch|flywheel|pressure plate/, 'Clutch'],
    [/gear|transmission|gearbox|differential/, 'Transmission'],
    [/radiator|coolant|thermostat|water pump/, 'Cooling'],
    [/headlight|tail light|bulb|lamp|led/, 'Lighting'],
    [/tyre|tire|wheel|rim|alloy/, 'Tyres & Wheels'],
    [/ac |a\/c|compressor|condenser|evaporator/, 'AC'],
    [/exhaust|muffler|catalytic|silencer/, 'Exhaust'],
    [/steering|rack|tie rod|power steering/, 'Steering'],
    [/engine|piston|gasket|timing|valve|belt/, 'Engine'],
    [/oil|fluid|lubricant|grease/, 'Oils & Fluids'],
    [/bumper|fender|door|mirror|body/, 'Body'],
    [/seat|dashboard|mat|interior/, 'Interior'],
  ];
  for (const [re, cat] of map) {
    if (re.test(t)) return cat;
  }
  return undefined;
}

function guessBrand(text: string): string | undefined {
  const brands = [
    'Bosch', 'Denso', 'NGK', 'Mann', 'Mahle', 'Valeo', 'Delphi', 'ACDelco',
    'Gabriel', 'Monroe', 'Brembo', 'TRW', 'SKF', 'Gates', 'Dayco', 'Philips',
    'Osram', 'Exide', 'Amaron', 'Motul', 'Castrol', 'Shell', 'Total', 'Honda',
    'Toyota', 'Maruti', 'Hyundai', 'Tata', 'Mahindra', 'Hero', 'TVS',
  ];
  const lower = text.toLowerCase();
  return brands.find((b) => lower.includes(b.toLowerCase()));
}

function extractOem(q: string): string | undefined {
  // If query looks like OEM/code, keep it
  if (/^[A-Z0-9][-A-Z0-9]{4,}$/i.test(q.trim())) return q.trim().toUpperCase();
  return undefined;
}
