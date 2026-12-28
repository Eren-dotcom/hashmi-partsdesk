// ── Product-link metadata parser (PURE — no React Native imports) ─────────────
// Parses ONLY public page metadata: OpenGraph, Twitter cards, JSON-LD Product
// schema, microdata, <title>, meta description, canonical. No rendering, no
// login/captcha handling, no anti-bot behaviour of any kind — blocked pages
// are classified honestly by `classifyBlockedPage` and rejected upstream.
// Kept pure so it can be fixture-tested under plain Node.

export interface LinkMetadata {
  title: string;          // <title> raw (page title)
  name?: string;          // best product name (LD > OG > Twitter > title)
  nameSource?: string;    // which field it came from
  brand?: string;
  sku?: string;
  mpn?: string;
  oem?: string;           // only from explicitly labelled title patterns (low-confidence)
  oemConfidenceNote?: string;
  gtin?: string;
  image?: string;         // resolved absolute URL
  images: string[];       // all resolved image URLs found
  price?: number;
  currency?: string;
  description?: string;
  category?: string;
  canonical?: string;
  domain: string;
  sourceUrl: string;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™',
  hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
};

export function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeCodePoint(parseInt(d, 10)))
    .replace(/&([a-zA-Z][a-zA-Z0-9]{1,30});/g, (m, name) => NAMED_ENTITIES[name.toLowerCase()] ?? m);
}

function safeCodePoint(n: number): string {
  try {
    if (!isFinite(n) || n < 0 || n > 0x10ffff) return '';
    return String.fromCodePoint(n);
  } catch {
    return '';
  }
}

function cleanText(s: string | undefined | null): string {
  if (!s) return '';
  return decodeHtmlEntities(String(s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function attrValue(tag: string, attr: string): string {
  const m = new RegExp(`\\b${attr}\\s*=\\s*"([^"]*)"`, 'i').exec(tag)
    || new RegExp(`\\b${attr}\\s*=\\s*'([^']*)'`, 'i').exec(tag);
  return m ? m[1] : '';
}

/** All <meta> tags as a map keyed by property|name (lowercased). */
function metaMap(html: string): Map<string, string> {
  const map = new Map<string, string>();
  const tagRe = /<meta\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    const tag = m[0];
    const key = (attrValue(tag, 'property') || attrValue(tag, 'name') || attrValue(tag, 'itemprop')).toLowerCase().trim();
    if (!key) continue;
    const content = attrValue(tag, 'content');
    if (content && !map.has(key)) map.set(key, decodeHtmlEntities(content).trim());
  }
  return map;
}

function resolveUrl(rel: string | undefined, base: string): string | undefined {
  if (!rel) return undefined;
  const trimmed = rel.trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:')) return undefined;
  try {
    return new URL(trimmed, base).toString();
  } catch {
    return undefined;
  }
}

/** Parse a price from whatever formatting sites use: ₹1,299.00 / $12.99 / 499,00 */
export function parseLoosePrice(v: unknown): number | undefined {
  if (typeof v === 'number') return isFinite(v) && v > 0 ? v : undefined;
  if (typeof v !== 'string') return undefined;
  let s = v.replace(/[₹$€£¥]/g, '').replace(/INR|USD|EUR|GBP/gi, '').trim();
  if (!s) return undefined;
  const hasDot = s.includes('.');
  const hasComma = s.includes(',');
  if (hasDot && hasComma) {
    // whichever separator comes last is the decimal separator
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (hasComma) {
    if (/,\d{2}$/.test(s) && !/,\d{3}$/.test(s)) s = s.replace(',', '.');
    else s = s.replace(/,/g, '');
  }
  const n = parseFloat(s.replace(/[^0-9.]/g, ''));
  return isFinite(n) && n > 0 ? n : undefined;
}

function ldString(v: any): string {
  if (typeof v === 'string') return v.trim();
  if (v && typeof v === 'object') {
    if (typeof v.name === 'string') return v.name.trim();
    if (typeof v.url === 'string') return v.url.trim();
    if (typeof v['@value'] === 'string') return v['@value'].trim();
  }
  return '';
}

function ldImage(v: any): string[] {
  const out: string[] = [];
  const push = (x: any) => {
    if (typeof x === 'string' && x.trim()) out.push(x.trim());
    else if (x && typeof x === 'object') {
      if (typeof x.url === 'string') out.push(x.url.trim());
      if (Array.isArray(x.contentUrl)) x.contentUrl.forEach(push);
      else if (typeof x.contentUrl === 'string') out.push(x.contentUrl.trim());
    }
  };
  if (Array.isArray(v)) v.forEach(push);
  else push(v);
  return out;
}

/** Walk parsed JSON-LD (object/array/@graph) and return Product nodes. */
function collectProducts(node: any, out: any[], depth = 0): void {
  if (!node || typeof node !== 'object' || depth > 6) return;
  if (Array.isArray(node)) {
    node.forEach((n) => collectProducts(n, out, depth + 1));
    return;
  }
  const types = node['@type'];
  const typeList = Array.isArray(types) ? types.map(String) : types ? [String(types)] : [];
  if (typeList.some((t) => t.toLowerCase() === 'product')) out.push(node);
  if (node['@graph']) collectProducts(node['@graph'], out, depth + 1);
  // Nested products can hide under offers/itemList etc. — shallow sweep.
  for (const k of ['itemListElement', 'mainEntity', 'item']) {
    if (node[k]) collectProducts(node[k], out, depth + 1);
  }
  if (Array.isArray(node.itemListElement)) {
    node.itemListElement.forEach((el: any) => collectProducts(el && el.item, out, depth + 1));
  }
}

interface LdProduct {
  name?: string; brand?: string; sku?: string; mpn?: string; gtin?: string;
  image?: string[]; price?: number; currency?: string; description?: string; category?: string;
}

function parseJsonLdProduct(html: string): LdProduct | null {
  const blockRe = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(html)) !== null) {
    const raw = match[1].trim();
    if (!raw) continue;
    let parsed: any = null;
    try { parsed = JSON.parse(raw); } catch { continue; }
    const products: any[] = [];
    collectProducts(parsed, products);
    const p = products[0];
    if (!p) continue;
    const offersNode = Array.isArray(p.offers) ? p.offers.find((o: any) => o && (o.price !== undefined || o['@type'] === 'Offer')) || p.offers[0] : p.offers;
    const result: LdProduct = {
      name: ldString(p.name) || undefined,
      brand: ldString(p.brand) || undefined,
      sku: ldString(p.sku) || undefined,
      mpn: ldString(p.mpn) || undefined,
      gtin: ldString(p.gtin14) || ldString(p.gtin13) || ldString(p.gtin) || ldString(p.gtin8) || undefined,
      image: ldImage(p.image),
      price: offersNode ? parseLoosePrice(offersNode.price) : undefined,
      currency: offersNode && typeof offersNode.priceCurrency === 'string' ? offersNode.priceCurrency.trim() : undefined,
      description: ldString(p.description) || undefined,
      category: ldString(p.category) || undefined,
    };
    if (result.gtin) result.gtin = result.gtin.replace(/[^0-9]/g, '') || result.gtin;
    return result;
  }
  return null;
}

function microdataValue(html: string, itemprop: string): string {
  const re = new RegExp(`<[^>]*\\bitemprop\\s*=\\s*["']${itemprop}["'][^>]*>`, 'i');
  const m = re.exec(html);
  if (!m) return '';
  const tag = m[0];
  const content = attrValue(tag, 'content') || attrValue(tag, 'value');
  if (content) return decodeHtmlEntities(content).trim();
  const rest = html.slice(m.index + m[0].length, m.index + m[0].length + 300);
  const text = /^[^<]*/.exec(rest)?.[0] || '';
  return cleanText(text);
}

/** OEM-looking token from a title — only when the title itself labels it. */
export function oemHeuristicFromTitle(title: string): { oem?: string; note?: string } {
  const patterns: Array<[RegExp, string]> = [
    [/\bOEM\s*(?:part\s*)?(?:no\.?|number|#)?\s*[:#-]?\s*([A-Z0-9][A-Z0-9\-/]{3,})/i, 'OEM labelled in title'],
    [/\bpart\s*(?:no\.?|number)\s*[:#-]?\s*([A-Z0-9][A-Z0-9\-/]{3,})/i, 'Part number labelled in title'],
    [/\bMPN\s*[:#-]?\s*([A-Z0-9][A-Z0-9\-/]{3,})/i, 'MPN labelled in title'],
  ];
  for (const [re, note] of patterns) {
    const m = re.exec(title);
    if (m && /[A-Za-z]/.test(m[1]) && /\d/.test(m[1])) return { oem: m[1].trim(), note };
  }
  return {};
}

export function domainOfUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function parseProductHtml(htmlIn: string, pageUrl: string): LinkMetadata {
  const html = (htmlIn || '').slice(0, 2_000_000);
  const domain = domainOfUrl(pageUrl);
  let origin = pageUrl;
  try { origin = new URL(pageUrl).origin; } catch { /* keep raw */ }

  const meta = metaMap(html);
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? cleanText(titleMatch[1]) : '';
  const canonicalMatch = /<link\b[^>]*\brel\s*=\s*["']canonical["'][^>]*>/i.exec(html);
  const canonical = canonicalMatch ? resolveUrl(attrValue(canonicalMatch[0], 'href'), pageUrl) : undefined;
  const baseForImages = canonical || pageUrl;

  const ld = parseJsonLdProduct(html);

  const ogTitle = meta.get('og:title') || '';
  const twTitle = meta.get('twitter:title') || '';
  const ogImage = meta.get('og:image') || meta.get('og:image:url') || '';
  const twImage = meta.get('twitter:image') || '';
  const ogDesc = meta.get('og:description') || '';
  const metaDesc = meta.get('description') || '';
  const ogPrice = parseLoosePrice(meta.get('product:price:amount') || meta.get('og:price:amount'));
  const ogCurrency = meta.get('product:price:currency') || meta.get('og:price:currency') || '';

  // Name priority: JSON-LD Product name > OG > Twitter > <title>
  let name: string | undefined;
  let nameSource: string | undefined;
  if (ld?.name) { name = ld.name; nameSource = 'JSON-LD Product'; }
  else if (ogTitle) { name = ogTitle; nameSource = 'OpenGraph og:title'; }
  else if (twTitle) { name = twTitle; nameSource = 'Twitter card'; }
  else if (title) { name = title; nameSource = '<title>'; }

  const brand = ld?.brand || meta.get('product:brand') || microdataValue(html, 'brand') || undefined;
  const sku = ld?.sku || microdataValue(html, 'sku') || undefined;
  const mpn = ld?.mpn || microdataValue(html, 'mpn') || undefined;
  const gtinRaw = ld?.gtin || microdataValue(html, 'gtin') || microdataValue(html, 'gtin14') || microdataValue(html, 'gtin13') || '';
  const gtin = gtinRaw.replace(/[^0-9]/g, '').length >= 8 ? gtinRaw.replace(/[^0-9]/g, '') : (gtinRaw || undefined);

  const images: string[] = [];
  const addImage = (u: string | undefined) => {
    const abs = resolveUrl(u, baseForImages);
    if (abs && !images.includes(abs)) images.push(abs);
  };
  (ld?.image || []).forEach(addImage);
  addImage(ogImage);
  addImage(twImage);
  addImage(microdataValue(html, 'image') || undefined);
  if (!images.length) {
    // og:image:secure_url + twitter:image:src variants already covered by map keys above are distinct;
    addImage(meta.get('og:image:secure_url') || undefined);
  }
  const image = images[0];

  const price = ld?.price ?? ogPrice ?? parseLoosePrice(microdataValue(html, 'price') || undefined);
  const currency = (ld?.currency || ogCurrency || microdataValue(html, 'priceCurrency') || '').trim() || undefined;
  const description = ld?.description || ogDesc || metaDesc || undefined;

  const heuristic = name ? oemHeuristicFromTitle(name) : {};

  return {
    title,
    name,
    nameSource,
    brand: brand ? cleanText(brand) : undefined,
    sku: sku ? cleanText(sku) : undefined,
    mpn: mpn ? cleanText(mpn) : undefined,
    oem: heuristic.oem,
    oemConfidenceNote: heuristic.oem ? `${heuristic.note} — Low confidence, verify in Review` : undefined,
    gtin,
    image,
    images,
    price,
    currency,
    description: description ? cleanText(description) : undefined,
    category: ld?.category ? cleanText(ld.category) : undefined,
    canonical,
    domain,
    sourceUrl: canonical || pageUrl,
  };
}

/** True when the page carries usable public product metadata. */
export function hasUsableMetadata(html: string): boolean {
  const meta = metaMap((html || '').slice(0, 500_000));
  if (meta.get('og:title') || meta.get('twitter:title')) return true;
  if (/application\/ld\+json/i.test(html)) {
    const ld = parseJsonLdProduct(html.slice(0, 500_000));
    if (ld && (ld.name || ld.image?.length)) return true;
  }
  return false;
}

/**
 * Classify a response that should NOT be treated as a product page.
 * Returns a plain-English reason, or null when the page looks usable.
 */
export function classifyBlockedPage(htmlIn: string, status: number): string | null {
  const html = (htmlIn || '').slice(0, 500_000);
  const lower = html.toLowerCase();
  if (status === 401 || status === 403) {
    return `The site refused automated access (HTTP ${status}) — it likely blocks fetching or needs a login. Hashmi does not bypass sign-ins.`;
  }
  if (status === 429) {
    return 'The site rate-limited this request (HTTP 429). Wait a while, or open the page in your browser.';
  }
  if (status === 404) return 'That link returned “not found” (HTTP 404). Check the URL, or open it in your browser.';
  if (status >= 400) return `The site returned HTTP ${status} — no product metadata could be read.`;
  if (hasUsableMetadata(html)) return null;
  if (/captcha|recaptcha|hcaptcha|verify you are (a )?human|are you a robot|unusual traffic|bot detection/.test(lower)) {
    return 'This looks like a captcha / bot-check page, not a product page. Open it in your browser instead.';
  }
  if (/(type\s*=\s*["']password["'])/.test(lower) && /sign[-\s]?in|log[-\s]?in/.test(lower)) {
    return 'This page is behind a sign-in wall. Hashmi never signs in or reuses sessions — open it in your browser.';
  }
  const textLen = lower.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]*>/g, '').trim().length;
  if (textLen < 120) {
    return 'This page appears to be a JavaScript app shell with no readable product metadata in the HTML. Many marketplaces render products with JS — open it in your browser.';
  }
  return 'No product name/image/price metadata (OpenGraph, Twitter card or JSON-LD) was found on this page.';
}

// ── robots.txt ────────────────────────────────────────────────────────────────
export interface RobotsVerdict {
  allowed: boolean;
  crawlDelaySec?: number;
  matchedRule?: string;
}

/**
 * Minimal robots.txt evaluation for Hashmi's own fetches: applies the best
 * matching group (our product token or `*`), longest-rule-wins, Allow beats
 * Disallow on ties — the standard algorithm, simplified. Advisory only.
 */
export function parseRobots(text: string, path: string): RobotsVerdict {
  const groups: Array<{ agents: string[]; rules: Array<{ type: 'allow' | 'disallow'; path: string }>; crawlDelay?: number }> = [];
  let current: (typeof groups)[number] | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;
    const mm = /^([^:]+):\s*(.*)$/.exec(line);
    if (!mm) continue;
    const field = mm[1].trim().toLowerCase();
    const value = mm[2].trim();
    if (field === 'user-agent') {
      if (!current || current.rules.length || current.crawlDelay !== undefined) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
    } else if (current && field === 'allow' && value) {
      current.rules.push({ type: 'allow', path: value });
    } else if (current && field === 'disallow' && value) {
      current.rules.push({ type: 'disallow', path: value });
    } else if (current && field === 'crawl-delay') {
      const n = parseInt(value, 10);
      if (isFinite(n) && n >= 0) current.crawlDelay = n;
    } else if (current && field === 'sitemap') {
      // informational only — ignored
    }
    if (field === 'user-agent') { /* group start handled above */ }
  }
  // Pick the most specific applicable group: token match beats '*'.
  const applicable = groups.filter((g) => g.agents.some((a) => a === '*' || a.includes('hashmi')));
  applicable.sort((a, b) => {
    const score = (g: (typeof groups)[number]) => (g.agents.some((x) => x.includes('hashmi')) ? 1 : 0);
    return score(b) - score(a);
  });
  const group = applicable[0];
  if (!group) return { allowed: true };
  let best: { len: number; type: 'allow' | 'disallow' } | null = null;
  for (const rule of group.rules) {
    if (path.startsWith(rule.path)) {
      if (!best || rule.path.length > best.len || (rule.path.length === best.len && rule.type === 'allow')) {
        best = { len: rule.path.length, type: rule.type };
      }
    }
  }
  return {
    allowed: !best || best.type === 'allow',
    crawlDelaySec: group.crawlDelay,
    matchedRule: best ? `${best.type}: ${group.rules.find((r) => r.path.length === best?.len && r.type === best.type)?.path}` : undefined,
  };
}
