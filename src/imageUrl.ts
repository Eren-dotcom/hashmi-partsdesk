// ── v1.3.1 image URL handling ───────────────────────────────────────────────
// The catalogue was written by many scrapers, so `imageUrl` in the wild holds
// everything from a clean CDN link to `//cdn/x.jpg`, ` http://…` with a stray
// space, `%20` inside the name, HTML entities, `data:` blobs, `file:` paths
// left over from a phone import, and plain junk ("null", "N/A", a page URL).
//
// Rendering those raw is why photos stayed blank on the phone: React Native
// will not load a protocol-relative URL, chokes on an unencoded space, blocks
// cleartext `http` on Android 9+, and happily shows a broken box for "null".
//
// This module is the single pure place that decides *what* may be loaded:
//   • trim + strip zero-width junk and wrapping quotes, decode &amp; etc.
//   • `//host/x.jpg`  → `https://host/x.jpg`
//   • `http://…`      → `https://…` when the host is a public host (safe upgrade)
//                       private/LAN hosts stay http and are flagged `needsCleartext`
//   • spaces and quotes in the path are percent-encoded, other escapes untouched
//   • `file://` / `content://` / `data:image/…;base64,` kept as-is
//   • placeholders, junk words, relative paths and page URLs rejected with a
//     reason (the UI then shows its own clean placeholder — never a broken box)
//
// It is deliberately dependency-free so the mock suites can call it directly.

/** Longest URL we will even try to load (guards against a whole HTML blob). */
export const MAX_IMAGE_URL_LEN = 2048;

/** Why a URL was refused. `''` means “fine, load it”. */
export type ImageReject =
  | ''
  | 'empty'
  | 'junk'
  | 'placeholder'
  | 'scheme'
  | 'relative'
  | 'no-host'
  | 'too-long'
  | 'bad-data';

export interface NormalizedImage {
  ok: boolean;
  /** The URL to actually give to <Image source={{uri}}> ('' when !ok). */
  url: string;
  reject: ImageReject;
  /** true when we had to rewrite the string at all (trim/upgrade/encode). */
  changed: boolean;
  /** http → https upgrade was applied (public host). */
  upgradedHttps: boolean;
  /** A plain-http URL on a private/LAN host: Android blocks it by default. */
  needsCleartext: boolean;
}

const EMPTY: NormalizedImage = {
  ok: false, url: '', reject: 'empty', changed: false, upgradedHttps: false, needsCleartext: false,
};

// Words that mean “no photo”, plus the shapes a broken export leaves behind.
const JUNK_WORDS = new Set([
  '', '-', '--', '---', '0', 'false', 'true', 'null', 'nil', 'undefined', 'n/a', 'na', 'none',
  'nan', 'no', 'noimage', 'no-image', '#', '/', '.', '..', '{}', '[]', '""', "''",
]);

// Placeholder art people put in spreadsheets instead of a product photo.
const PLACEHOLDER_RE =
  /minion|picture[-_+ ]?coming[-_+ ]?soon|coming[-_+ ]?soon|no[-_+ ]?image|image[-_+ ]?(not[-_+ ]?available|placeholder)|placeholder[-_+ ]?image|image[-_+ ]?not[-_+ ]?found|dummy|sample[-_+ ]?image|blank\.(png|gif|jpg)|spacer\.(gif|png)|1x1\.(png|gif)/i;

// A base64 data URI is only accepted for an image and only at a sane size.
const DATA_IMAGE_RE = /^data:image\/(png|jpe?g|webp|gif|bmp|avif);base64,[a-z0-9+/=\s]{16,}$/i;

const PRIVATE_HOST_RE =
  /^(localhost|127(\.\d{1,3}){3}|10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}|\[?::1\]?|.*\.local)$/i;

/** True for hosts Android/iOS will treat as cleartext-only (LAN, loopback). */
export function isPrivateImageHost(host: string): boolean {
  const h = String(host || '').toLowerCase().replace(/:\d+$/, '');
  if (!h) return false;
  return PRIVATE_HOST_RE.test(h);
}

const stripWrappingQuotes = (s: string): string => {
  let v = s;
  for (let i = 0; i < 3; i++) {
    if (v.length >= 2 && ((v[0] === '"' && v[v.length - 1] === '"')
      || (v[0] === "'" && v[v.length - 1] === "'")
      || (v[0] === '`' && v[v.length - 1] === '`')
      || (v[0] === '<' && v[v.length - 1] === '>'))) {
      v = v.slice(1, -1).trim();
    } else break;
  }
  return v;
};

const decodeEntities = (s: string): string => s
  .replace(/&amp;/gi, '&')
  .replace(/&quot;/gi, '"')
  .replace(/&#0*39;/g, "'")
  .replace(/&#x27;/gi, "'")
  .replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>');

/** Percent-encode only the characters that actually break a URL request. */
function encodePathSafely(url: string): string {
  return url
    .replace(/ /g, '%20')
    .replace(/"/g, '%22')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E')
    .replace(/\|/g, '%7C');
}

/**
 * Normalize one catalogue image field. Never throws; unreadable input becomes
 * an explicit reject reason so the screen can show its own placeholder.
 */
export function normalizeImageUrl(
  raw: unknown,
  opts: { allowHttpsUpgrade?: boolean; allowData?: boolean; allowFile?: boolean } = {},
): NormalizedImage {
  const { allowHttpsUpgrade = true, allowData = true, allowFile = true } = opts;
  if (raw === null || raw === undefined) return { ...EMPTY };
  let s = typeof raw === 'string' ? raw : String(raw);
  const original = s;
  // zero-width / BOM / non-breaking spaces / tabs & newlines from spreadsheets
  s = s.replace(/[\u200B-\u200D\uFEFF\u00A0]/g, ' ');
  s = s.replace(/[\r\n\t]+/g, ' ').trim();
  s = stripWrappingQuotes(s);
  s = decodeEntities(s);
  s = s.trim();

  const changedSoFar = s !== original;

  if (!s) return { ...EMPTY, changed: changedSoFar };
  if (JUNK_WORDS.has(s.toLowerCase())) {
    return { ok: false, url: '', reject: 'junk', changed: changedSoFar, upgradedHttps: false, needsCleartext: false };
  }
  if (PLACEHOLDER_RE.test(s) && !/^https?:\/\//i.test(s)) {
    // "no_image.png" as a bare word — but a real URL that merely contains the
    // word "placeholder" in a query string is judged below by its host.
    return { ok: false, url: '', reject: 'placeholder', changed: changedSoFar, upgradedHttps: false, needsCleartext: false };
  }
  if (s.length > MAX_IMAGE_URL_LEN) {
    return { ok: false, url: '', reject: 'too-long', changed: changedSoFar, upgradedHttps: false, needsCleartext: false };
  }

  // data: image blobs (phone imports, tiny logos pasted into a sheet)
  if (/^data:/i.test(s)) {
    if (!allowData) return { ok: false, url: '', reject: 'scheme', changed: changedSoFar, upgradedHttps: false, needsCleartext: false };
    if (DATA_IMAGE_RE.test(s)) {
      return { ok: true, url: s, reject: '', changed: changedSoFar, upgradedHttps: false, needsCleartext: false };
    }
    return { ok: false, url: '', reject: 'bad-data', changed: changedSoFar, upgradedHttps: false, needsCleartext: false };
  }

  // local phone files (a photo the owner attached) — never rewritten
  if (/^(file|content):\/\//i.test(s)) {
    if (!allowFile) return { ok: false, url: '', reject: 'scheme', changed: changedSoFar, upgradedHttps: false, needsCleartext: false };
    return { ok: true, url: s, reject: '', changed: changedSoFar, upgradedHttps: false, needsCleartext: false };
  }

  // protocol-relative: //cdn.example.com/x.jpg — very common, was dropped before
  let upgradedHttps = false;
  if (/^\/\//.test(s)) { s = `https:${s}`; upgradedHttps = true; }

  if (/^\/[^/]/.test(s)) {
    // "/images/x.jpg" — no host, cannot be resolved offline
    return { ok: false, url: '', reject: 'relative', changed: true, upgradedHttps: false, needsCleartext: false };
  }

  const m = /^(https?):\/\/([^/?#]+)(.*)$/i.exec(s);
  if (!m) {
    // "https:////" — the scheme is there but no host at all.
    const reject: ImageReject = /^https?:\/\//i.test(s) ? 'no-host' : 'scheme';
    return { ok: false, url: '', reject, changed: changedSoFar, upgradedHttps: false, needsCleartext: false };
  }
  const scheme = m[1].toLowerCase();
  const host = m[2];
  const restRaw = m[3] || '';

  // A host must look like a host. We accept dotted hosts, IPs, localhost and
  // single-label intranet names ("http://imgserver/…)": a strict “must contain a
  // dot” rule rejected real shop servers and made the photo look missing.
  const hostNoPort = host.replace(/:\d+$/, '');
  const looksLikeHost = /^\[?[a-z0-9.\-_]+\]?$/i.test(hostNoPort);
  if (!looksLikeHost) {
    return { ok: false, url: '', reject: 'no-host', changed: changedSoFar, upgradedHttps: false, needsCleartext: false };
  }
  // A page URL is not an image.
  if (/\.(html?|php|aspx?|jsp)(\?|#|$)/i.test(restRaw)) {
    return { ok: false, url: '', reject: 'placeholder', changed: changedSoFar, upgradedHttps: false, needsCleartext: false };
  }

  const rest = encodePathSafely(restRaw);
  const privateHost = isPrivateImageHost(hostNoPort);

  if (scheme === 'http') {
    if (privateHost) {
      // Keep it (the owner's own LAN server) but flag it: Android blocks it.
      const url = `http://${host.toLowerCase()}${rest}`;
      return { ok: true, url, reject: '', changed: url !== original.trim(), upgradedHttps: false, needsCleartext: true };
    }
    if (allowHttpsUpgrade) {
      const url = `https://${host.toLowerCase()}${rest}`;
      return { ok: true, url, reject: '', changed: true, upgradedHttps: true, needsCleartext: false };
    }
    const url = `http://${host.toLowerCase()}${rest}`;
    return { ok: true, url, reject: '', changed: url !== original.trim(), upgradedHttps: false, needsCleartext: true };
  }

  const url = `https://${host.toLowerCase()}${rest}`;
  return { ok: true, url, reject: '', changed: url !== original.trim() || upgradedHttps, upgradedHttps, needsCleartext: false };
}

/** Normalize + dedupe a list of image fields, keeping order, capped. */
export function normalizeImageList(list: unknown, cap = 12): string[] {
  const src = Array.isArray(list) ? list : [];
  const out: string[] = [];
  for (const item of src) {
    const n = normalizeImageUrl(item);
    if (!n.ok) continue;
    if (out.includes(n.url)) continue;
    out.push(n.url);
    if (out.length >= Math.max(1, Math.floor(cap))) break;
  }
  return out;
}

/**
 * The only fields that may be used as a photo. `source`, `sourceUrl` and
 * `otherSourceUrl` are PAGE links (the listing the row was scraped from) —
 * loading one as an image is the bug that showed a web page in the gallery.
 */
export function imageFieldsOf(part: Record<string, unknown> | null | undefined): unknown[] {
  if (!part) return [];
  const out: unknown[] = [];
  if (Array.isArray(part.images)) out.push(...part.images);
  if (typeof part.imageUrl === 'string') out.push(part.imageUrl);
  if (typeof part.image === 'string') out.push(part.image);
  if (typeof part.thumbnail === 'string') out.push(part.thumbnail);
  return out;
}

/** True when this string is one of the page-link columns (never an image). */
export function isPageLinkField(name: string): boolean {
  return /^(source|sourceUrl|source_url|otherSourceUrl|other_source_url|productUrl|pageUrl)$/i.test(String(name || ''));
}

/** Short, human label for a reject reason (used by the placeholder line). */
export function imageRejectLabel(reason: ImageReject): string {
  switch (reason) {
    case 'empty': return 'No photo for this part';
    case 'junk': return 'No photo for this part';
    case 'placeholder': return 'No photo for this part';
    case 'relative': return 'Photo link is incomplete';
    case 'no-host': return 'Photo link is incomplete';
    case 'scheme': return 'Photo link is not a web address';
    case 'too-long': return 'Photo link is too long';
    case 'bad-data': return 'Photo data is unreadable';
    default: return '';
  }
}
