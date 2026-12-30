// ── v1.2.7 Home combined search ─────────────────────────────────────────────
// One search box on Home answers BOTH questions a counter needs:
//   “do I have this in my shop?”        → stock quantity / price / rack
//   “does this part exist at all?”      → catalogue reference (no stock)
//
// The two are NEVER blended into one list. Inventory results come first under
// their own heading, catalogue matches follow under theirs, and a catalogue hit
// for something the shop already stocks is badged “in stock” while still being
// routed to the catalogue detail (reference). That keeps the v1.2.5 promise:
// the catalogue is reference-only and never invents stock.
//
// Everything here is pure: bounded slicing, ordering, dedupe and routing are
// decided without a DB, so the merge rules are unit-testable.

/** Hard caps. Home must never run an unbounded query or render a long list. */
export const HOME_INVENTORY_LIMIT = 8;
export const HOME_CATALOGUE_LIMIT = 8;
/** Below this many typed characters Home stays quiet (no query at all). */
export const HOME_MIN_CHARS = 2;

export interface HomeInventoryRow {
  id: string;
  name?: string;
  sku?: string;
  qty?: number;
  price?: number;
  rack?: string;
  /** Any of the codes the user might have typed. */
  codes?: string[];
}

export interface HomeCatalogueRow {
  id: string;
  name?: string;
  brand?: string;
  oem?: string;
  partNumber?: string;
  category?: string;
}

export type HomeRoute =
  | { screen: 'ItemDetail'; params: { itemId: string } }
  | { screen: 'CatalogueDetail'; params: { partId: string } };

export interface HomeInventoryHit extends HomeInventoryRow {
  kind: 'inventory';
  /** One-line stock summary built only from real fields. */
  line: string;
  route: HomeRoute;
}

export interface HomeCatalogueHit extends HomeCatalogueRow {
  kind: 'catalogue';
  /** True when the shop also stocks this part (inventory wins the top slot). */
  alsoInStock: boolean;
  line: string;
  route: HomeRoute;
}

export interface HomeSearchView {
  /** '' when there is nothing worth showing. */
  query: string;
  inventory: HomeInventoryHit[];
  catalogue: HomeCatalogueHit[];
  inventoryHeading: string;
  catalogueHeading: string;
  /** Shown under the inventory heading when the shop has none of it. */
  inventoryEmpty: string;
  /** Shown when the catalogue has nothing (honest, never fake rows). */
  catalogueEmpty: string;
  /** 0 when neither side has a hit. */
  total: number;
}

/** Normalise a code for cross-source comparison: letters+digits, upper case. */
export function codeKey(v: unknown): string {
  return String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const money = (n: number): string => `₹${Math.round(n).toLocaleString('en-IN')}`;

/** Stock line: qty first (the counter always wants the number). */
export function inventoryLine(row: HomeInventoryRow): string {
  const qty = num(row.qty);
  const bits: string[] = [];
  if (qty > 0) bits.push(`${qty} in stock`);
  else if (row.qty !== undefined && row.qty !== null) bits.push('out of stock');
  const price = num(row.price);
  if (price > 0) bits.push(money(price));
  if (row.rack && String(row.rack).trim()) bits.push(`rack ${String(row.rack).trim()}`);
  if (row.sku && String(row.sku).trim()) bits.push(`SKU ${String(row.sku).trim()}`);
  return bits.join(' · ');
}

/**
 * Turn catalogue SEARCH results into Home rows.
 *
 * searchCatalogueSemantic() returns ScoredPart wrappers (`{ part, score,
 * reasons }`). Passing those straight to buildHomeSearch() meant every Home
 * catalogue hit lost its name/id (rendered “Unnamed part”, tapped through with
 * an undefined part id). The Catalogue screen always map()s to `.part`; Home
 * now does the same, in one place, and tolerates raw parts too.
 */
export function catalogueRowsFromSearch(rows: unknown): HomeCatalogueRow[] {
  const list = Array.isArray(rows) ? rows : [];
  const out: HomeCatalogueRow[] = [];
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    const anyRow = row as { part?: HomeCatalogueRow } & HomeCatalogueRow;
    const part = (anyRow.part && typeof anyRow.part === 'object') ? anyRow.part : anyRow;
    if (!part || part.id === undefined || part.id === null || String(part.id) === '') continue;
    out.push(part);
  }
  return out;
}

export function catalogueLine(row: HomeCatalogueRow): string {
  const bits: string[] = [];
  if (row.brand && String(row.brand).trim()) bits.push(String(row.brand).trim());
  if (row.oem && String(row.oem).trim()) bits.push(`OEM ${String(row.oem).trim()}`);
  else if (row.partNumber && String(row.partNumber).trim()) bits.push(`#${String(row.partNumber).trim()}`);
  if (row.category && String(row.category).trim()) bits.push(String(row.category).trim());
  return bits.join(' · ') || 'Reference only';
}

/**
 * Build the whole Home view from the two result sets. Bounded, ordered,
 * de-duplicated, and honest about empty sides.
 */
export function buildHomeSearch(input: {
  query: string;
  inventory?: HomeInventoryRow[] | null;
  catalogue?: HomeCatalogueRow[] | null;
  /** True when the catalogue is installed — an absent catalogue is not “no match”. */
  catalogueReady?: boolean;
}): HomeSearchView {
  const query = String((input && input.query) || '').trim();
  const base: HomeSearchView = {
    query: '',
    inventory: [],
    catalogue: [],
    inventoryHeading: 'In your inventory',
    catalogueHeading: 'In catalogue (reference only)',
    inventoryEmpty: '',
    catalogueEmpty: '',
    total: 0,
  };
  if (query.length < HOME_MIN_CHARS) return base;

  const invRows = Array.isArray(input.inventory) ? input.inventory.filter(Boolean) : [];
  const catRows = Array.isArray(input.catalogue) ? input.catalogue.filter(Boolean) : [];

  const inventory: HomeInventoryHit[] = invRows.slice(0, HOME_INVENTORY_LIMIT).map((r) => ({
    ...r,
    kind: 'inventory' as const,
    line: inventoryLine(r),
    route: { screen: 'ItemDetail' as const, params: { itemId: String(r.id) } },
  }));

  // Codes the shop actually holds, so a catalogue hit can be badged truthfully.
  const heldCodes = new Set<string>();
  for (const r of invRows) {
    for (const c of Array.isArray(r.codes) ? r.codes : []) {
      const k = codeKey(c);
      if (k.length >= 3) heldCodes.add(k);
    }
  }
  const alsoStocked = (r: HomeCatalogueRow): boolean => {
    for (const raw of [r.oem, r.partNumber]) {
      const k = codeKey(raw);
      if (k.length >= 3 && heldCodes.has(k)) return true;
    }
    return false;
  };

  const inventoryIds = new Set(inventory.map((r) => String(r.id)));
  const seen = new Set<string>();
  const catalogue: HomeCatalogueHit[] = [];
  for (const r of catRows) {
    const id = String(r.id);
    if (!id || seen.has(id) || inventoryIds.has(id)) continue;
    seen.add(id);
    catalogue.push({
      ...r,
      kind: 'catalogue',
      alsoInStock: alsoStocked(r),
      line: catalogueLine(r),
      route: { screen: 'CatalogueDetail', params: { partId: id } },
    });
    if (catalogue.length >= HOME_CATALOGUE_LIMIT) break;
  }

  const catalogueReady = input.catalogueReady !== false;
  // A catalogue hit the shop already stocks is pulled to the top of the
  // catalogue block ("the same part, other brand"). This used to be attempted
  // by the caller BEFORE alsoInStock existed, so the ordering was a no-op.
  const catalogueOrdered = orderCatalogueHits(catalogue);
  return {
    ...base,
    query,
    inventory,
    catalogue: catalogueOrdered,
    inventoryHeading: inventory.length ? `In your inventory (${inventory.length})` : 'In your inventory',
    // A catalogue hit that the shop also stocks is pulled to the top of the
    // catalogue block — the owner usually wants “the same part, other brand”.
    catalogueHeading: catalogue.length ? `In catalogue — reference only (${catalogue.length})` : 'In catalogue (reference only)',
    inventoryEmpty: inventory.length
      ? ''
      : 'Not in your inventory. Nothing is added to stock by searching — use “Add to Inventory” on a part to stock it.',
    catalogueEmpty: catalogueReady
      ? (catalogue.length ? '' : 'Nothing in the offline catalogue matched those words. Try the OEM or part number, or a shorter word.')
      : 'The offline catalogue is not installed on this phone, so only your inventory was searched.',
    total: inventory.length + catalogue.length,
  };
}

/**
 * Ordering used by the screens: in-stock catalogue hits first inside the
 * catalogue block (they are the likeliest next question), otherwise stable.
 */
export function orderCatalogueHits(rows: HomeCatalogueHit[]): HomeCatalogueHit[] {
  const list = Array.isArray(rows) ? rows.slice() : [];
  return list
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (Number(b.r.alsoInStock) - Number(a.r.alsoInStock)) || (a.i - b.i))
    .map((x) => x.r);
}

/** True when Home should run a query at all (keeps typing silent and cheap). */
export function shouldSearchHome(q: string): boolean {
  return String(q || '').trim().length >= HOME_MIN_CHARS;
}

/**
 * The one-line honesty note under the box. Explains that nothing was added,
 * nothing was fabricated, and what each block means.
 */
export function homeSearchNote(view: HomeSearchView | null | undefined): string {
  if (!view || !view.query) return '';
  if (view.total === 0) return 'No match in your inventory or the catalogue. Check the spelling, or scan the barcode.';
  if (view.inventory.length && view.catalogue.length) return 'Your stock is listed first; catalogue rows are reference only and never change stock.';
  if (view.inventory.length) return 'Found in your inventory. Catalogue search found no extra part for these words.';
  return 'Not in your inventory — these are catalogue reference matches only.';
}
