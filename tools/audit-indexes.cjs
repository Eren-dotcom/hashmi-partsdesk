#!/usr/bin/env node
/*
 * audit-indexes.cjs — v1.2.7 index / FTS / query-plan evidence.
 *
 * The app creates its lookup indexes at first open (`ensureCatalogueIndexes`,
 * idempotent, keyed by the catalogue bundle marker). This tool proves — on the
 * owner's real catalogue file — that the hot queries actually USE those
 * indexes, and prints the query plan before and after the migration.
 *
 * Usage:
 *   node tools/audit-indexes.cjs assets/catalogue.db.gz
 *   node tools/audit-indexes.cjs /path/to/catalogue.db --json out.json
 *
 * It never modifies the catalogue file: gz input is decompressed to a temp copy,
 * indexes are created on that copy, and the temp file is deleted afterwards.
 * Requires the test-only better-sqlite3 (same as the DB suite): npm i --no-save better-sqlite3
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

function loadDatabase() {
  try { return require('better-sqlite3'); } catch {
    console.error('better-sqlite3 is required for the query-plan audit: npm i --no-save better-sqlite3');
    process.exit(2);
  }
}

const INDEXES = [
  ['idx_cat_brand', 'parts', 'brand'],
  ['idx_cat_category', 'parts', 'category'],
  ['idx_cat_type', 'parts', 'type'],
  ['idx_cat_subcategory', 'parts', 'subcategory'],
  ['idx_cat_oem', 'parts', 'oem'],
  ['idx_cat_partno', 'parts', 'part_number'],
  ['idx_cat_barcode', 'parts', 'barcode'],
  ['idx_cat_year_from', 'parts', 'year_from'],
  ['idx_cat_year_to', 'parts', 'year_to'],
  ['idx_cat_fuel', 'parts', 'fuel'],
];

// The statements the screens actually issue, in the shapes catalogue.ts builds.
const HOT_QUERIES = [
  { name: 'vehicle brand chips', sql: 'SELECT brand AS v, COUNT(*) AS n FROM parts GROUP BY brand', params: [] },
  { name: 'category counts for a car (compat join)', sql: 'SELECT p.category AS v, COUNT(DISTINCT p.id) AS n FROM vehicles v JOIN compat c ON c.vehicle = v.id JOIN parts p ON p.id = c.part WHERE v.make = ? AND v.model = ? GROUP BY p.category', params: ['Maruti Suzuki', 'Swift'] },
  { name: 'exact OEM lookup', sql: 'SELECT id, name FROM parts WHERE oem = ? LIMIT 5', params: ['C1BZ6068H'] },
  { name: 'exact part-number lookup', sql: 'SELECT id, name FROM parts WHERE part_number = ? LIMIT 5', params: ['BP-1'] },
  { name: 'barcode lookup', sql: 'SELECT id, name FROM parts WHERE barcode = ? LIMIT 1', params: ['8901234567890'] },
  { name: 'paged category browse', sql: 'SELECT id, name FROM parts WHERE category = ? ORDER BY name LIMIT 30 OFFSET 0', params: ['Brakes'] },
  { name: 'fitment text contains', sql: "SELECT id, name FROM parts WHERE fitment_text LIKE '%swift%' LIMIT 30", params: [] },
  { name: 'compat page for one part', sql: 'SELECT c.* FROM compat c WHERE c.part = ? LIMIT 20', params: ['p1'] },
];

function columns(db, table) {
  try { return db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name); } catch { return []; }
}

function planOf(db, sql, params) {
  try {
    return db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(params || []).map((r) => r.detail).join(' | ');
  } catch (e) {
    return `ERROR: ${e.message}`;
  }
}

function hasFts(db) {
  try {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='parts_fts'").get();
    return row ? { exists: true, externalContent: /content\s*=/i.test(String(row.sql || '')) } : { exists: false, externalContent: false };
  } catch { return { exists: false, externalContent: false }; }
}

function main() {
  const args = process.argv.slice(2);
  const jsonIdx = args.indexOf('--json');
  const jsonOut = jsonIdx >= 0 ? args[jsonIdx + 1] : '';
  const input = args.find((a, i) => !a.startsWith('-') && (jsonIdx < 0 || i !== jsonIdx + 1));

  if (!input) {
    console.log('usage: node tools/audit-indexes.cjs <catalogue.db|catalogue.db.gz> [--json out.json]');
    console.log('       (no catalogue handy? tests/run-db-tests.cjs builds a fixture and exercises the same plans)');
    process.exit(1);
  }
  if (!fs.existsSync(input)) {
    console.error(`no such file: ${input}`);
    process.exit(1);
  }

  const Database = loadDatabase();
  // The audit CREATES indexes to prove the plan changes, so it always works on a
  // copy — a catalogue file is 100s of MB of the owner's data and this tool must
  // never be the thing that edits it.
  const temp = path.join(os.tmpdir(), `hashmi-audit-${process.pid}.db`);
  if (/\.gz$/i.test(input)) {
    fs.writeFileSync(temp, zlib.gunzipSync(fs.readFileSync(input)));
    console.log(`decompressed ${path.basename(input)} → temp copy (original untouched)`);
  } else {
    fs.copyFileSync(input, temp);
    console.log(`copied ${path.basename(input)} → temp copy (original untouched)`);
  }
  const dbPath = temp;

  const db = new Database(dbPath, { readonly: false });
  const report = { file: input, parts: null, fts: null, indexes: [], plans: [] };

  try {
    const partsCols = columns(db, 'parts');
    report.parts = { columns: partsCols.length, rows: (() => { try { return db.prepare('SELECT COUNT(*) AS n FROM parts').get().n; } catch { return null; } })() };
    report.fts = hasFts(db);

    // 1. which of the migration's indexes already exist / are applicable
    for (const [name, table, col] of INDEXES) {
      const tCols = table === 'parts' ? partsCols : columns(db, table);
      const applicable = tCols.includes(col);
      let present = false;
      try { present = !!db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name=?").get(name); } catch { /* ignore */ }
      report.indexes.push({ name, table, column: col, applicable, present });
    }
    for (const [name, table, col] of [['idx_cat_veh_make', 'vehicles', 'make'], ['idx_cat_veh_model', 'vehicles', 'model'], ['idx_cat_compat_part', 'compat', 'part'], ['idx_cat_compat_vehicle', 'compat', 'vehicle']]) {
      const tCols = columns(db, table);
      const applicable = tCols.includes(col);
      let present = false;
      try { present = !!db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name=?").get(name); } catch { /* ignore */ }
      report.indexes.push({ name, table, column: col, applicable, present });
    }

    // 2. plans BEFORE
    for (const q of HOT_QUERIES) report.plans.push({ query: q.name, before: planOf(db, q.sql, q.params) });

    // 3. apply the same idempotent migration the app applies
    let created = 0;
    for (const row of report.indexes) {
      if (!row.applicable) continue;
      try {
        const before = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name=?").get(row.name);
        db.exec(`CREATE INDEX IF NOT EXISTS ${row.name} ON ${row.table} (${row.column})`);
        if (!before) created += 1;
      } catch (e) {
        console.log(`  could not create ${row.name}: ${e.message}`);
      }
    }
    db.exec('ANALYZE').catch ? null : null;

    // 4. plans AFTER — the evidence the report quotes
    for (const p of report.plans) {
      const q = HOT_QUERIES.find((x) => x.name === p.query);
      p.after = planOf(db, q.sql, q.params);
    }

    console.log(`\nparts rows: ${report.parts.rows} · columns: ${report.parts.columns}`);
    console.log(`FTS: ${report.fts.exists ? `present (${report.fts.externalContent ? 'external-content' : 'standalone'})` : 'absent — LIKE fallback is used'}`);
    console.log(`indexes applicable: ${report.indexes.filter((i) => i.applicable).length} · already present: ${report.indexes.filter((i) => i.present).length} · created now: ${created}`);
    for (const i of report.indexes) {
      console.log(`  ${i.applicable ? (i.present ? 'present ' : 'created ') : 'n/a     '} ${i.name.padEnd(24)} ${i.table}(${i.column})`);
    }
    console.log('\nquery plans (SEARCH … USING INDEX/COVERING INDEX = good, SCAN … = full table pass):');
    if (Number(report.parts.rows) < 5000) {
      console.log('  NOTE: this file has few rows, and SQLite legitimately prefers a full scan on a tiny table.');
      console.log('        Run it on the real catalogue (100k+ rows) for the numbers the report should quote.');
    }
    for (const p of report.plans) {
      const good = /USING\s+(COVERING\s+)?INDEX|USING INTEGER PRIMARY KEY/i.test(p.after);
      console.log(`\n  ${good ? '✓' : '·'} ${p.query}`);
      console.log(`      before: ${p.before}`);
      console.log(`      after : ${p.after}`);
    }
  } finally {
    try { db.close(); } catch { /* ignore */ }
    if (temp) { try { fs.unlinkSync(temp); } catch { /* ignore */ } }
  }

  if (jsonOut) {
    fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2));
    console.log(`\njson written: ${jsonOut}`);
  }
  console.log('\nThe catalogue FILE was never modified — the migration ran on a copy.');
}

main();
