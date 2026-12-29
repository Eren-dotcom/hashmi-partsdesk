// ── Product-link fetching (Addendum 5) ────────────────────────────────────────
// Manual, user-initiated fetches ONLY — one at a time, honestly identified,
// robots.txt respected, rate limits enforced in persisted settings state:
//   • ≥ 3s between any two link fetches
//   • ≥ 30s between fetches to the same domain (more if robots Crawl-delay says so)
// No login walls bypassed, no cookies/sessions, no captcha solving, no
// anti-bot evasion. Blocked responses become honest, specific errors.

import { getSetting, setSetting } from './db';
import { APP_VERSION } from './constants';
import {
  classifyBlockedPage, domainOfUrl, parseProductHtml, parseRobots, type LinkMetadata,
} from './linkparse';

export const LINK_FETCH_GAP_MS = 3000;
export const LINK_DOMAIN_COOLDOWN_MS = 30000;
const FETCH_TIMEOUT_MS = 10000;
const ROBOTS_TIMEOUT_MS = 6000;
const STATE_KEY = 'link_fetch_state_v1';
const USER_AGENT = `Hashmi/${APP_VERSION} (Android auto-parts inventory app; manual link import)`;

interface FetchState {
  lastGlobalAt: number;
  domains: Record<string, number>; // domain -> last page-fetch started at
}

async function readState(): Promise<FetchState> {
  try {
    const raw = await getSetting(STATE_KEY, '{}');
    const parsed = JSON.parse(raw || '{}');
    return {
      lastGlobalAt: +parsed.lastGlobalAt || 0,
      domains: parsed.domains && typeof parsed.domains === 'object' ? parsed.domains : {},
    };
  } catch {
    return { lastGlobalAt: 0, domains: {} };
  }
}

async function writeState(state: FetchState): Promise<void> {
  await setSetting(STATE_KEY, JSON.stringify(state)).catch(() => undefined);
}

export interface RateStatus {
  waitMs: number;
  reason?: string;
  lastFetchAt: number;
  domainLastFetchAt: number;
}

/** Current wait before another fetch is allowed (0 = go now). */
export async function linkRateStatus(url: string): Promise<RateStatus> {
  const state = await readState();
  const now = Date.now();
  const domain = domainOfUrl(url);
  const domainLast = domain ? +state.domains[domain] || 0 : 0;
  const globalWait = Math.max(0, state.lastGlobalAt + LINK_FETCH_GAP_MS - now);
  const domainWait = Math.max(0, domainLast + LINK_DOMAIN_COOLDOWN_MS - now);
  const waitMs = Math.max(globalWait, domainWait);
  let reason: string | undefined;
  if (waitMs > 0) {
    reason = domainWait >= globalWait && domain
      ? `Same-domain cooldown: wait ${Math.ceil(waitMs / 1000)}s before fetching ${domain} again (max 1 link / 30s per site).`
      : `Wait ${Math.ceil(waitMs / 1000)}s between link fetches.`;
  }
  return { waitMs, reason, lastFetchAt: state.lastGlobalAt, domainLastFetchAt: domainLast };
}

const MAX_PAGE_BYTES = 2_000_000;

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<{ status: number; text: string; contentType: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.8',
      },
    });
    // Refuse oversized pages before/after reading the body (hostile or
    // runaway pages must not exhaust memory on a low-end phone).
    const declared = Number(res.headers.get('content-length') || 0);
    if (declared > MAX_PAGE_BYTES) {
      throw new LinkFetchError('NETWORK', `Page is too large (${Math.round(declared / 1000)} KB) — enter the product details manually.`);
    }
    const text = await res.text();
    if (text.length > MAX_PAGE_BYTES) {
      throw new LinkFetchError('NETWORK', 'Page is too large — enter the product details manually.');
    }
    return { status: res.status, text, contentType: res.headers.get('content-type') || '' };
  } finally {
    clearTimeout(timer);
  }
}

export class LinkFetchError extends Error {
  code: 'RATE' | 'ROBOTS' | 'BLOCKED' | 'BAD_URL' | 'NETWORK' | 'TIMEOUT';
  waitMs?: number;
  domain?: string;
  constructor(code: LinkFetchError['code'], message: string, opts?: { waitMs?: number; domain?: string }) {
    super(message);
    this.code = code;
    this.waitMs = opts?.waitMs;
    this.domain = opts?.domain;
  }
}

export interface FetchPageResult {
  metadata: LinkMetadata;
  fetchedAt: number;
  finalUrl: string;
}

/**
 * Fetch + parse one product URL. Throws LinkFetchError with an honest reason.
 * Order: validate → rate limit → robots.txt → page fetch → classify → parse.
 */
export async function fetchProductLink(rawUrl: string): Promise<FetchPageResult> {
  const urlInput = (rawUrl || '').trim();
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(urlInput);
  } catch {
    throw new LinkFetchError('BAD_URL', 'That does not look like a full URL. Paste the complete product link (starting with https://).');
  }
  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    throw new LinkFetchError('BAD_URL', 'Only http(s) product links can be imported.');
  }
  const domain = domainOfUrl(parsedUrl.toString());

  // ── Rate limit (persisted, visible) ──
  const rate = await linkRateStatus(parsedUrl.toString());
  if (rate.waitMs > 0) {
    throw new LinkFetchError('RATE', rate.reason || 'Wait a moment before the next fetch.', { waitMs: rate.waitMs, domain });
  }

  // ── robots.txt (best-effort check; disallow = hard stop) ──
  let crawlDelaySec: number | undefined;
  try {
    const robotsUrl = `${parsedUrl.origin}/robots.txt`;
    const robots = await fetchWithTimeout(robotsUrl, ROBOTS_TIMEOUT_MS);
    if (robots.status === 200 && robots.text) {
      const verdict = parseRobots(robots.text, parsedUrl.pathname);
      crawlDelaySec = verdict.crawlDelaySec;
      if (!verdict.allowed) {
        throw new LinkFetchError(
          'ROBOTS',
          `${domain} disallows automated fetching of this path (robots.txt${verdict.matchedRule ? ` — ${verdict.matchedRule}` : ''}). Hashmi respects that: open the page in your browser and use manual entry, or paste details from the page.`,
          { domain },
        );
      }
    }
    // 404/other on robots.txt: no rules published — proceed (standard behaviour).
  } catch (e) {
    if (e instanceof LinkFetchError) throw e;
    // robots.txt unreachable (network/timeout): proceed cautiously to the page
    // fetch, which will surface its own honest error if the network is down.
  }

  // ── Record fetch start for rate limiting (before the request goes out) ──
  const state = await readState();
  state.lastGlobalAt = Date.now();
  if (domain) {
    // domains[] stores the fetch-start time; linkRateStatus adds the 30s
    // cooldown. A robots Crawl-delay above 30s lengthens it by shifting the
    // stored start forward by the excess.
    const cooldownMs = crawlDelaySec && crawlDelaySec * 1000 > LINK_DOMAIN_COOLDOWN_MS
      ? crawlDelaySec * 1000 : LINK_DOMAIN_COOLDOWN_MS;
    state.domains[domain] = Date.now() + (cooldownMs - LINK_DOMAIN_COOLDOWN_MS);
  }
  await writeState(state);

  // ── Page fetch ──
  let page: { status: number; text: string; contentType: string };
  try {
    page = await fetchWithTimeout(parsedUrl.toString(), FETCH_TIMEOUT_MS);
  } catch (e: any) {
    if (e?.name === 'AbortError') {
      throw new LinkFetchError('TIMEOUT', `The site did not respond within ${FETCH_TIMEOUT_MS / 1000}s. Open the link in your browser, or try again later.`, { domain });
    }
    throw new LinkFetchError('NETWORK', `Network error fetching ${domain}: ${e?.message || 'no connection'}. Check internet and retry.`, { domain });
  }

  const blocked = classifyBlockedPage(page.text, page.status);
  if (blocked) {
    throw new LinkFetchError('BLOCKED', blocked, { domain });
  }
  if (!/html/i.test(page.contentType) && page.contentType && !/text|html|xml|json/i.test(page.contentType)) {
    throw new LinkFetchError('BLOCKED', `${domain} returned ${page.contentType} instead of a web page — nothing to parse. Open it in your browser.`, { domain });
  }

  const metadata = parseProductHtml(page.text, parsedUrl.toString());
  return { metadata, fetchedAt: Date.now(), finalUrl: parsedUrl.toString() };
}
