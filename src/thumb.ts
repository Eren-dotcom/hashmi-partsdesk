// ── Thumbnail cache (optimization 3) ─────────────────────────────────────────
// Item photos on the phone can be full-size camera images (several MB). Lists
// render dozens of them, so each photo is resized ONCE (expo-image-manipulator)
// to a small JPEG kept in the app cache dir; after that every list scroll reads
// the tiny file. In-memory map dedupes concurrent requests; failures fall back
// to the original URI (the placeholder art still covers load/error states).

import * as ImageManipulator from 'expo-image-manipulator';
import * as FS from 'expo-file-system';

const memCache = new Map<string, string>();
const inflight = new Map<string, Promise<string | null>>();

function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

let cacheDirPromise: Promise<any | null> | null = null;
function thumbDir(): Promise<any | null> {
  if (!cacheDirPromise) {
    cacheDirPromise = (async () => {
      try {
        const Paths: any = (FS as any).Paths;
        const cache: any = Paths?.cache;
        if (!cache) return null;
        const dir = new (FS as any).Directory(cache);
        try { dir.create({ intermediates: true, idempotent: true }); } catch { /* exists */ }
        const sub = new (FS as any).Directory(dir, 'hashmi-thumbs');
        try { sub.create({ intermediates: true, idempotent: true }); } catch { /* exists */ }
        return sub;
      } catch {
        return null;
      }
    })();
  }
  return cacheDirPromise;
}

/** Small resized copy of a LOCAL photo file, or null when not applicable
 *  (remote http(s) images are passed through by callers). */
export async function getThumbnailUri(uri: string, width = 240): Promise<string | null> {
  if (!uri || !uri.startsWith('file://')) return null;
  const key = `${fnv(uri)}-${Math.max(64, Math.round(width))}`;
  const hit = memCache.get(key);
  if (hit) return hit;
  const pending = inflight.get(key);
  if (pending) return pending;
  const task = (async (): Promise<string | null> => {
    try {
      const dir = await thumbDir();
      if (dir) {
        const existing = new (FS as any).File(dir, `${key}.jpg`);
        if (existing.exists) {
          memCache.set(key, existing.uri);
          return existing.uri;
        }
      }
      const res = await ImageManipulator.manipulateAsync(
        uri,
        [{ resize: { width: Math.max(64, Math.round(width)) } }],
        { compress: 0.72, format: ImageManipulator.SaveFormat.JPEG },
      );
      if (!res?.uri) return null;
      if (dir) {
        try {
          const dest = new (FS as any).File(dir, `${key}.jpg`);
          const src = new (FS as any).File(res.uri);
          try { if (dest.exists) dest.delete(); } catch { /* noop */ }
          await src.copy(dest);
          memCache.set(key, dest.uri);
          return dest.uri;
        } catch {
          memCache.set(key, res.uri);
          return res.uri;
        }
      }
      memCache.set(key, res.uri);
      return res.uri;
    } catch {
      return null;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, task);
  return task;
}

/** Test/diagnostic hook: how many thumbnails are memoised this session. */
export function thumbnailCacheSize(): number {
  return memCache.size;
}
