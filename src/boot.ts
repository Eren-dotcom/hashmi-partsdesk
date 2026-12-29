// ── Splash / boot progress (pure helpers, shared by store + splash UI) ───────
// Progress is REAL, not theatre: each stage below is set by the store only
// when that startup step has actually begun/completed. The bar eases toward
// the stage value and only reaches 100% once the store reports ready — it
// can never fake-complete, and a failed boot surfaces as an honest error
// state (with retry) instead of an endless bar.

export type BootStage = 'starting' | 'database' | 'shop' | 'ready';

/** Progress reached once the given stage is entered (monotonic by design). */
export const BOOT_STAGE_PROGRESS: Record<BootStage, number> = {
  starting: 0.12,
  database: 0.45,
  shop: 0.8,
  ready: 1,
};

/** Human label shown beside the bar for each stage. */
export const BOOT_STAGE_LABELS: Record<BootStage, string> = {
  starting: 'Starting Hashmi…',
  database: 'Opening your shop data…',
  shop: 'Loading settings & stock…',
  ready: 'Ready',
};

/** Bar target for a stage; `ready` (store flag) always means a full bar. */
export function bootProgressForStage(stage: BootStage, ready: boolean): number {
  if (ready || stage === 'ready') return 1;
  const v = BOOT_STAGE_PROGRESS[stage] ?? 0.12;
  return Math.min(0.97, Math.max(0, v));
}

/** Exact brand tagline shown on the loading screen (Sorted highlighted). */
export const SPLASH_TAGLINE = 'Stock • Scan • Sell • Sorted';

/** Rotating helpful tips (stock / scan / billing / khata). All truths about
 *  features already in the app — nothing promised that doesn't exist. */
export const SPLASH_TIPS: string[] = [
  'Scan = no typing, details fill in',
  'Low stock flags itself before you run out',
  'Bills in seconds — share on WhatsApp',
  'Khata keeps every hisaab clear',
];

/** Next tip index, wrapping at the end (pure, for the rotation timer). */
export function nextSplashTip(current: number, count: number = SPLASH_TIPS.length): number {
  if (count <= 0) return 0;
  return ((current + 1) % count + count) % count;
}
