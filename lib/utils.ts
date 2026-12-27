import { Fitment } from './types';

export function formatINR(n: number | null | undefined, decimals = 0): string {
  const v = Number(n) || 0;
  try {
    return (
      '₹' +
      v.toLocaleString('en-IN', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      })
    );
  } catch {
    return `₹${v.toFixed(decimals)}`;
  }
}

export function formatQty(n: number): string {
  const v = Number(n) || 0;
  return Number.isInteger(v) ? String(v) : v.toFixed(2);
}

export function todayISO(): string {
  return new Date().toISOString();
}

export function startOfDay(d = new Date()): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

export function endOfDay(d = new Date()): Date {
  const x = new Date(d);
  x.setHours(23, 59, 59, 999);
  return x;
}

export function startOfMonth(d = new Date()): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

export function startOfYear(d = new Date()): Date {
  return new Date(d.getFullYear(), 0, 1);
}

export function addDays(d: Date, days: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + days);
  return x;
}

export function toDateKey(d: Date | string): string {
  const x = typeof d === 'string' ? new Date(d) : d;
  return x.toISOString().slice(0, 10);
}

export function amountInWords(amount: number): string {
  const ones = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
    'Seventeen', 'Eighteen', 'Nineteen',
  ];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  const num = Math.round(Math.abs(amount));
  if (num === 0) return 'Zero Rupees Only';

  function twoDigits(n: number): string {
    if (n < 20) return ones[n];
    return tens[Math.floor(n / 10)] + (n % 10 ? ' ' + ones[n % 10] : '');
  }
  function threeDigits(n: number): string {
    if (n < 100) return twoDigits(n);
    return ones[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' + twoDigits(n % 100) : '');
  }

  let n = num;
  const crore = Math.floor(n / 10000000);
  n %= 10000000;
  const lakh = Math.floor(n / 100000);
  n %= 100000;
  const thousand = Math.floor(n / 1000);
  n %= 1000;
  const hundred = n;

  const parts: string[] = [];
  if (crore) parts.push(threeDigits(crore) + ' Crore');
  if (lakh) parts.push(threeDigits(lakh) + ' Lakh');
  if (thousand) parts.push(threeDigits(thousand) + ' Thousand');
  if (hundred) parts.push(threeDigits(hundred));
  return parts.join(' ') + ' Rupees Only';
}

export function generateSKU(name: string, brand?: string): string {
  const a = (brand || 'GEN').replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase() || 'GEN';
  const b = (name || 'ITEM').replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() || 'ITEM';
  const c = Date.now().toString(36).slice(-4).toUpperCase();
  return `${a}-${b}-${c}`;
}

export function locationLabel(rack?: string, shelf?: string, bin?: string): string {
  const parts = [rack, shelf, bin].filter(Boolean);
  return parts.length ? parts.join(' · ') : '—';
}

export function parseFitment(json: string | null | undefined): Fitment[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function fitmentToString(f: Fitment[]): string {
  if (!f?.length) return '';
  return f
    .map((x) => {
      const years =
        x.year_from || x.year_to
          ? ` ${x.year_from || ''}${x.year_from && x.year_to ? '-' : ''}${x.year_to || ''}`
          : '';
      return `${x.make} ${x.model}${years}${x.variant ? ' ' + x.variant : ''}`.trim();
    })
    .join(', ');
}

export function parseScanPayload(raw: string): {
  code: string;
  name?: string;
  brand?: string;
  oem?: string;
  sku?: string;
  category?: string;
  price?: number;
  extra?: Record<string, any>;
} {
  const text = (raw || '').trim();
  if (!text) return { code: '' };

  // JSON payload
  if (text.startsWith('{')) {
    try {
      const j = JSON.parse(text);
      return {
        code: String(j.barcode || j.code || j.sku || j.oem || text),
        name: j.name || j.part_name || j.title,
        brand: j.brand || j.make,
        oem: j.oem || j.oem_number,
        sku: j.sku,
        category: j.category,
        price: j.price || j.mrp || j.selling_price,
        extra: j,
      };
    } catch {
      /* fallthrough */
    }
  }

  // URL with query params
  try {
    if (text.includes('://') || text.startsWith('http')) {
      const u = new URL(text);
      const sku = u.searchParams.get('sku') || u.searchParams.get('SKU');
      const oem = u.searchParams.get('oem') || u.searchParams.get('OEM');
      const name = u.searchParams.get('name') || u.searchParams.get('part');
      const brand = u.searchParams.get('brand');
      const code = sku || oem || u.pathname.split('/').filter(Boolean).pop() || text;
      return { code, name: name || undefined, brand: brand || undefined, oem: oem || undefined, sku: sku || undefined };
    }
  } catch {
    /* fallthrough */
  }

  // key=value pairs
  if (text.includes('=') && text.includes(';')) {
    const map: Record<string, string> = {};
    text.split(/[;|&]/).forEach((p) => {
      const [k, ...rest] = p.split('=');
      if (k && rest.length) map[k.trim().toLowerCase()] = rest.join('=').trim();
    });
    return {
      code: map.barcode || map.code || map.sku || map.oem || text,
      name: map.name,
      brand: map.brand,
      oem: map.oem,
      sku: map.sku,
      category: map.category,
      price: map.price ? Number(map.price) : undefined,
    };
  }

  return { code: text };
}

export function pctChange(current: number, previous: number): number | null {
  if (previous === 0) {
    if (current === 0) return 0;
    return null; // honest: undefined comparison at zero base
  }
  return ((current - previous) / Math.abs(previous)) * 100;
}

export function debounce<T extends (...args: any[]) => void>(fn: T, ms: number) {
  let t: any;
  return (...args: Parameters<T>) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

export function safeNum(v: any, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}
