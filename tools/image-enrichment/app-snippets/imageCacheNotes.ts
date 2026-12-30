/**
 * Isolated app snippet — NOT wired into the Muse app.
 *
 * Operational notes for serving enriched product images: cache headers, CDN,
 * and an optional service-worker cache. This module documents the policy as
 * typed constants and provides a small helper that builds the cache-control
 * header value. It intentionally contains no network calls.
 */

export interface CachePolicy {
  /** Cache-Control value recommended for product image responses. */
  cacheControl: string;
  /** Cache TTL in seconds (7 days for stable product imagery). */
  ttlSeconds: number;
  /** Whether the service worker may cache the response offline. */
  serviceWorkerCacheable: boolean;
  /** Whether the CDN may cache the response at the edge. */
  cdnCacheable: boolean;
}

/**
 * Product images are immutable once published (the enrichment pipeline never
 * rewrites an accepted image_url in place; updates are new URLs or explicit
 * corrections). Long-lived caching is safe; use cache-busting via the URL
 * (versioned path or query) when an image is corrected.
 *
 * Recommended response headers for image_url responses:
 *   Content-Type: image/webp | image/png | image/jpeg | image/gif
 *   Cache-Control: public, max-age=604800, immutable
 *   (add `s-maxage` / `Stale-While-Revalidate` if served through a CDN)
 */
export const PRODUCT_IMAGE_CACHE_POLICY: CachePolicy = {
  cacheControl: "public, max-age=604800, immutable",
  ttlSeconds: 604800,
  serviceWorkerCacheable: true,
  cdnCacheable: true,
};

/**
 * Placeholder/fallback assets (inline SVG data URIs or local files) should not
 * be cached aggressively — they can change with the app release.
 */
export const PLACEHOLDER_CACHE_POLICY: CachePolicy = {
  cacheControl: "no-cache",
  ttlSeconds: 0,
  serviceWorkerCacheable: false,
  cdnCacheable: false,
};

/**
 * Builds the Cache-Control header value for a given policy.
 * Keeps the policy in one place so CDN config and service-worker logic agree.
 */
export function cacheControlFor(policy: CachePolicy): string {
  return policy.cacheControl;
}

/**
 * Service-worker note (implementation sketch, not wired in):
 *
 *  1. On fetch, serve from the Cache Storage cache first (stale-while-revalidate
 *     for image requests only; never cache HTML or the catalogue API).
 *  2. Only cache responses whose URL matches /^\/(images|cdn\/)/ and whose
 *     Content-Type starts with "image/".
 *  3. Cap the cache (e.g. 200 MB, LRU eviction) so the SW does not consume
 *     unbounded storage on mobile devices.
 *  4. Never cache responses from enrichment source pages — those belong to the
 *     pipeline, not the client; the client only ever requests our own CDN URLs.
 */
export function isServiceWorkerCacheableUrl(url: string): boolean {
  return /^\/(images|cdn\/)/.test(url);
}
