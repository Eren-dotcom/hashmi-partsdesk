// ── On-device OCR via Google ML Kit Text Recognition ─────────────────────────
// Bundled Latin model works offline with no cloud key. Devanagari (Hindi) is
// requested through ML Kit's script recognizer where the build supports it;
// when it yields nothing we fall through to Latin, then to the labelled
// cloud fallback (services.ocrImageSmart). Availability is probed honestly:
// the native module exists only in dev/production builds (not Expo Go), so
// `isMlkitAvailable()` drives UI wording instead of pretending.

import { NativeModules } from 'react-native';

export type OcrScript = 'Latin' | 'Devanagari';
export type OnDeviceOcrSource = 'mlkit-latin' | 'mlkit-devanagari';

export interface OnDeviceOcrResult {
  text: string;
  source: OnDeviceOcrSource;
}

let cachedModule: any = null;
let probedModule = false;
// Bug 10: the reason the last on-device attempt failed (unavailable module,
// decode error, empty read). Callers surface this instead of silently
// falling through, so "OCR did nothing" becomes an actionable message.
let lastError = '';

/** Why the last ML Kit attempt failed ('' when it succeeded/unused). */
export function getLastMlkitError(): string {
  return lastError;
}

function loadModule(): any | null {
  if (!probedModule) {
    probedModule = true;
    try {
      // Lazy require: importing eagerly is safe, but only the native call
      // should ever fail in builds without the module linked.
      cachedModule = require('@react-native-ml-kit/text-recognition');
    } catch {
      cachedModule = null;
    }
  }
  return cachedModule;
}

/** True only when the native ML Kit module is actually linked in this build. */
export function isMlkitAvailable(): boolean {
  try {
    if (!NativeModules.TextRecognition) {
      lastError = 'ML Kit native module is not linked in this build (needs a dev/production build — it is not inside Expo Go)';
      return false;
    }
    const m = loadModule();
    const ok = !!m && typeof (m.default?.recognize ?? m.recognize) === 'function';
    if (!ok) lastError = 'ML Kit JS module loaded but exposes no recognize()';
    return ok;
  } catch (e: any) {
    lastError = e?.message || 'ML Kit availability probe failed';
    return false;
  }
}

/**
 * Recognize text fully on-device. Returns null when ML Kit is unavailable in
 * this build, errors, or reads nothing — callers then try the next script /
 * the cloud fallback and label which one produced the text.
 */
export async function recognizeOnDevice(
  uri: string,
  script: OcrScript = 'Latin',
): Promise<OnDeviceOcrResult | null> {
  if (!isMlkitAvailable()) return null;
  try {
    const m = loadModule();
    const recognize = m.default?.recognize ?? m.recognize;
    const res = await recognize(uri, script);
    const text = String(res?.text || '').trim();
    if (!text) { lastError = 'ML Kit read no text from this image'; return null; }
    lastError = '';
    return { text, source: script === 'Devanagari' ? 'mlkit-devanagari' : 'mlkit-latin' };
  } catch (e: any) {
    lastError = e?.message || 'ML Kit recognition failed';
    return null;
  }
}
