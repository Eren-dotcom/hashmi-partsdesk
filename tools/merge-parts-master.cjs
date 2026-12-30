#!/usr/bin/env node
// ── Hashmi parts_master.csv enrichment importer (v1.2.6) ────────────────────
// The shipped catalogue.db is SLIM: the original parts_master.csv (89,084 rows)
// carries 14 extra fields that the slim DB does not. The app already READS all
// of them when present (and hides them when empty), so merging them in is a
// data step, not a code change.
//
//   node tools/merge-parts-master.cjs --db catalogue.db --csv parts_master.csv --dry-run
//   node tools/merge-parts-master.cjs --db catalogue.db --csv parts_master.csv
//   node tools/merge-parts-master.cjs --db catalogue.db --csv parts_master.csv --create-ready-tables
//
// What it does
//   1. Adds any missing enrichment columns to `parts` (idempotent, no data loss).
//      Nothing is ever dropped, renamed or overwritten except the enrichment
//      columns themselves (and only for rows the CSV actually matches).
//   2. Matches CSV rows to catalogue rows by part_number, then oem, then id.
//   3. Copies ONLY the fields that are present and non-empty in the CSV. A
//      blank CSV cell never blanks an existing value.
//   4. --create-ready-tables also creates the empty, schema-ready tables for
//      data this catalogue does not have yet (seller offers, price history,
//      dimensions/weight are columns on parts). The UI stays hidden until rows
//      exist — no invented values.
//
// Requires:  npm install --no-save better-sqlite3
// After merging, re-run the inspector to confirm the new fill rates:
//   node tools/catalogue-inspector.cjs catalogue.db --table parts

const fs = require('fs');
const path = require('path');
const readline = require('readline');

function arg(flag, dflt) {
  const i = process.argv.indexOf(flag);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
const has = (flag) => process.argv.includes(flag);

// CSV field -> catalogue column. These are the exact names the app maps
// (see PART_ALIASES in src/catalogue.ts); extra candidates are accepted too.
const ENRICH_COLUMNS = [
  ['brand_type_guess', 'TEXT'], ['part_number_type', 'TEXT'], ['replacement_interval_hint', 'TEXT'],
  ['other_source_price_inr', 'REAL'], ['other_source_url', 'TEXT'], ['manufacturer_verified', 'TEXT'],
  ['crosscheck_source', 'TEXT'], ['crosscheck_status', 'TEXT'], ['verification_status', 'TEXT'],
  ['notes', 'TEXT'], ['compatible_model_count', 'INTEGER'], ['source_category_raw', 'TEXT'],
  ['fuel_applicability', 'TEXT'], ['year_applicability_raw', 'TEXT'],
  // Schema-ready fields: not in the shipped zip; appear in the app automatically
  // once these columns hold real values.
  ['country_of_origin', 'TEXT'], ['weight', 'TEXT'], ['dimensions', 'TEXT'],
  ['manufacturer_name', 'TEXT'], ['manufacturer_address', 'TEXT'], ['warranty', 'TEXT'],
  ['images_json', 'TEXT'], ['position', 'TEXT'],
];
const CSV_ALIASES = {
  brand_type_guess: ['brand_type_guess', 'brand_type', 'origin'],
  part_number_type: ['part_number_type'],
  replacement_interval_hint: ['replacement_interval_hint', 'replacement_interval'],
  other_source_price_inr: ['other_source_price_inr', 'other_source_price'],
  other_source_url: ['other_source_url', 'alternate_source_url'],
  manufacturer_verified: ['manufacturer_verified'],
  crosscheck_source: ['crosscheck_source'],
  crosscheck_status: ['crosscheck_status'],
  verification_status: ['verification_status'],
  notes: ['notes', 'remarks'],
  compatible_model_count: ['compatible_model_count'],
  source_category_raw: ['source_category_raw'],
  fuel_applicability: ['fuel_applicability'],
  year_applicability_raw: ['year_applicability_raw'],
  country_of_origin: ['country_of_origin', 'country'],
  weight: ['weight', 'weight_g'],
  dimensions: ['dimensions'],
  manufacturer_name: ['manufacturer_name', 'manufacturer'],
  manufacturer_address: ['manufacturer_address'],
  warranty: ['warranty', 'warranty_months'],
  images_json: ['images_json', 'image_urls'],
  position: ['position'],
};

/** RFC-4180-ish CSV line splitter (quotes, escaped quotes, embedded commas). */
function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out.map((v) => v.trim());
}

async function main() {
  const dbPath = arg('--db', '');
  const csvPath = arg('--csv', '');
  const dryRun = has('--dry-run');
  if (!dbPath || !csvPath) {
    console.log('Usage: node tools/merge-parts-master.cjs --db catalogue.db --csv parts_master.csv [--dry-run] [--create-ready-tables]');
    process.exit(1);
  }
  if (!fs.existsSync(dbPath)) { console.error(`Not found: ${dbPath}`); process.exit(1); }
  if (!fs.existsSync(csvPath)) { console.error(`Not found: ${csvPath}`); process.exit(1); }
  let Database;
  try { Database = require('better-sqlite3'); } catch {
    console.error('Requires better-sqlite3:  npm install --no-save better-sqlite3');
    process.exit(2);
  }
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');

  const existing = new Set(db.prepare('PRAGMA table_info("parts")').all().map((c) => c.name));
  if (!existing.size) { console.error('No parts table in this file.'); process.exit(1); }
  const toAdd = ENRICH_COLUMNS.filter(([c]) => !existing.has(c));
  console.log(`parts table: ${db.prepare('SELECT COUNT(*) AS n FROM parts').get().n.toLocaleString('en-IN')} rows`);
  console.log(`columns to add: ${toAdd.length ? toAdd.map(([c]) => c).join(', ') : 'none (already present)'}`);

  if (has('--create-ready-tables')) {
    const ready = [
      `CREATE TABLE IF NOT EXISTS offers (id TEXT PRIMARY KEY, part_id TEXT, seller TEXT, price REAL, url TEXT, stock TEXT, fetched_at INTEGER)`,
      `CREATE INDEX IF NOT EXISTS idx_offers_part ON offers(part_id)`,
      `CREATE TABLE IF NOT EXISTS price_history (id TEXT PRIMARY KEY, part_id TEXT, price REAL, recorded_at INTEGER, source TEXT)`,
      `CREATE INDEX IF NOT EXISTS idx_price_history_part ON price_history(part_id, recorded_at)`,
    ];
    if (!dryRun) for (const sql of ready) db.exec(sql);
    console.log(`schema-ready tables (offers, price_history): ${dryRun ? 'would create' : 'created'}`);
  }

  if (!dryRun) {
    for (const [col, type] of toAdd) {
      db.exec(`ALTER TABLE parts ADD COLUMN "${col}" ${type}`);
      console.log(`  + ${col} ${type}`);
    }
  }

  // ── read the CSV header ───────────────────────────────────────────────────
  const rl = readline.createInterface({ input: fs.createReadStream(csvPath, 'utf8'), crlfDelay: Infinity });
  let idx = {};
  let headerSeen = false;
  const rows = [];
  for await (const line of rl) {
    if (!headerSeen) {
      const head = parseCsvLine(line);
      head.forEach((h, i) => { idx[h] = i; });
      headerSeen = true;
      console.log(`CSV columns: ${head.length}`);
      continue;
    }
    if (!line.trim()) continue;
    rows.push(parseCsvLine(line));
  }
  console.log(`CSV data rows: ${rows.length.toLocaleString('en-IN')}`);

  const pick = (row, field) => {
    for (const alias of (CSV_ALIASES[field] || [field])) {
      const i = idx[alias];
      if (i === undefined) continue;
      const v = row[i];
      if (v !== undefined && String(v).trim() !== '') return String(v).trim();
    }
    return '';
  };

  const matchCols = ['part_number', 'oem', 'id'].filter((c) => existing.has(c) || !dryRun);
  const sets = ENRICH_COLUMNS.map(([c]) => c);
  // COALESCE(? , col): a blank CSV cell can never blank an existing value.
  const setSql = sets.map((c) => `"${c}" = COALESCE(?, "${c}")`).join(', ');
  const matchCol = matchCols.includes('part_number') ? 'part_number' : (matchCols[0] || 'id');
  const updateSql = `UPDATE parts SET ${setSql} WHERE "${matchCol}" = ? COLLATE NOCASE`;
  const idSql = `UPDATE parts SET ${setSql} WHERE id = ?`;

  let matched = 0;
  let unmatched = 0;
  let touched = 0;
  const stmtP = dryRun ? null : db.prepare(updateSql);
  const stmtId = dryRun ? null : db.prepare(idSql);
  const existsP = db.prepare('SELECT 1 FROM parts WHERE part_number = ? COLLATE NOCASE LIMIT 1');
  const existsO = db.prepare('SELECT 1 FROM parts WHERE oem = ? COLLATE NOCASE LIMIT 1');
  const existsI = db.prepare('SELECT 1 FROM parts WHERE id = ? LIMIT 1');

  if (!dryRun) db.exec('BEGIN');
  for (const row of rows) {
    const values = sets.map((f) => {
      const v = pick(row, f);
      if (v === '') return null;
      if (f === 'other_source_price_inr') { const n = parseFloat(v); return Number.isFinite(n) ? n : null; }
      if (f === 'compatible_model_count') { const n = parseInt(v, 10); return Number.isFinite(n) ? n : null; }
      return v;
    });
    if (values.every((v) => v === null)) continue; // nothing real to copy
    const pn = pick(row, 'part_number');
    const oem = pick(row, 'oem');
    const id = pick(row, 'id');
    let hit = false;
    if (pn && existsP.get(pn)) { if (!dryRun) touched += stmtP.run(...values, pn).changes; hit = true; }
    else if (oem && existsO.get(oem)) { if (!dryRun) touched += stmtP.run(...values, oem).changes; hit = true; }
    else if (id && existsI.get(id)) { if (!dryRun) touched += stmtId.run(...values, id).changes; hit = true; }
    if (hit) matched++; else unmatched++;
  }
  if (!dryRun) db.exec('COMMIT');

  console.log(`\nmatched CSV rows : ${matched.toLocaleString('en-IN')}`);
  console.log(`unmatched        : ${unmatched.toLocaleString('en-IN')} (left untouched — no invented links)`);
  console.log(`catalogue rows updated: ${touched.toLocaleString('en-IN')}${dryRun ? '  [dry run — nothing written]' : ''}`);
  console.log(`\nVerify with:  node tools/catalogue-inspector.cjs ${dbPath} --table parts`);
  db.close();
}

main().catch((e) => { console.error('Merge failed:', e && e.message ? e.message : e); process.exit(1); });
