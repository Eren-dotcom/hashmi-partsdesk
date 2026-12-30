#!/usr/bin/env node
// ── Hashmi catalogue inspector (v1.2.6) ─────────────────────────────────────
// Prints EVERY table/column of a real catalogue file with row counts, filled %
// per field and sample rows, so the data inventory can be re-verified on any
// machine (or on a phone-pulled catalogue.db) without opening a SQL client.
//
//   node tools/catalogue-inspector.cjs Hashmi-catalogue-106227.zip
//   node tools/catalogue-inspector.cjs catalogue.db.gz
//   node tools/catalogue-inspector.cjs catalogue.db --samples 5 --json out.json
//   node tools/catalogue-inspector.cjs catalogue.db --table parts
//
// Accepts: a .zip (the catalogue zip with catalogue.db.gz inside), a .gz, or a
// plain .db. Read-only — it never writes to the catalogue.
//
// Requires a SQLite driver. better-sqlite3 ships with the test tooling:
//   npm install --no-save better-sqlite3
// (Node 22+ can also use the built-in node:sqlite; that is tried second.)

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

function arg(flag, dflt) {
  const i = process.argv.indexOf(flag);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
const has = (flag) => process.argv.includes(flag);

/** Minimal central-directory reader: extract one .db/.db.gz entry from a zip. */
function extractFromZip(zipPath, outDir) {
  const buf = fs.readFileSync(zipPath);
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a zip file (no end-of-central-directory record)');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const found = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nameLen).toString('utf8');
    off += 46 + nameLen + extraLen + commentLen;
    if (!/\.(db|sqlite|db\.gz|sqlite\.gz)$/i.test(name)) continue;
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const data = buf.slice(dataStart, dataStart + compSize);
    const raw = method === 0 ? data : zlib.inflateRawSync(data);
    const outName = path.join(outDir, path.basename(name));
    fs.writeFileSync(outName, raw);
    found.push(outName);
  }
  if (!found.length) throw new Error('No .db / .db.gz entry inside the zip');
  return found[0];
}

function resolveDbPath(input, tmp) {
  if (/\.zip$/i.test(input)) return extractFromZip(input, tmp);
  if (/\.gz$/i.test(input)) {
    const out = path.join(tmp, path.basename(input).replace(/\.gz$/i, ''));
    fs.writeFileSync(out, zlib.gunzipSync(fs.readFileSync(input)));
    return out;
  }
  return input;
}

function openDb(file) {
  try {
    const Database = require('better-sqlite3');
    return { kind: 'better-sqlite3', db: new Database(file, { readonly: true, fileMustExist: true }) };
  } catch (e) {
    try {
      const { DatabaseSync } = require('node:sqlite');
      return { kind: 'node:sqlite', db: new DatabaseSync(file, { readOnly: true }) };
    } catch {
      console.error('No SQLite driver available. Run:  npm install --no-save better-sqlite3');
      process.exit(2);
    }
  }
}

function all(handle, sql, params = []) {
  if (handle.kind === 'better-sqlite3') {
    const stmt = handle.db.prepare(sql);
    return /^\s*(select|pragma|with)/i.test(sql) ? stmt.all(...params) : (stmt.run(...params), []);
  }
  const stmt = handle.db.prepare(sql);
  return /^\s*(select|pragma|with)/i.test(sql) ? stmt.all(...params) : (stmt.run(...params), []);
}

const fmt = (n) => (typeof n === 'number' ? n.toLocaleString('en-IN') : String(n));
const pct = (v, total) => (total > 0 ? `${((v / total) * 100).toFixed(1)}%` : '—');

function main() {
  const input = process.argv[2];
  if (!input || has('--help') || input === '--help') {
    console.log('Usage: node tools/catalogue-inspector.cjs <catalogue.zip|catalogue.db.gz|catalogue.db> [--samples N] [--table name] [--json out.json]');
    process.exit(input ? 0 : 1);
  }
  if (!fs.existsSync(input)) { console.error(`Not found: ${input}`); process.exit(1); }
  const samples = Math.max(0, parseInt(arg('--samples', '3'), 10));
  const onlyTable = arg('--table', '');
  const jsonOut = arg('--json', '');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hashmi-inspect-'));
  const dbPath = resolveDbPath(input, tmp);
  const size = fs.statSync(dbPath).size;
  const handle = openDb(dbPath);

  const report = {
    source: path.resolve(input),
    extracted: dbPath === input ? '' : dbPath,
    driver: handle.kind,
    sizeBytes: size,
    generatedAt: new Date().toISOString(),
    tables: {},
  };

  const tables = all(handle, "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .map((r) => ({ name: r.name, type: r.type }));
  const indexes = all(handle, "SELECT tbl_name, name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%'");

  console.log(`\n=== Hashmi catalogue inspector ===`);
  console.log(`file    : ${path.resolve(input)}`);
  if (report.extracted) console.log(`extracted: ${dbPath}`);
  console.log(`driver  : ${handle.kind}`);
  console.log(`size    : ${fmt(size)} bytes`);
  console.log(`tables  : ${tables.length} · indexes: ${indexes.length}\n`);

  for (const t of tables) {
    if (onlyTable && t.name !== onlyTable) continue;
    const cols = all(handle, `PRAGMA table_info("${t.name}")`).map((c) => ({ name: c.name, type: c.type || '' }));
    let total = 0;
    try {
      total = Number((all(handle, `SELECT COUNT(*) AS n FROM "${t.name}"`)[0] || {}).n || 0);
    } catch { total = 0; }
    console.log(`── ${t.name} (${t.type}) — ${fmt(total)} rows · ${cols.length} columns`);
    const colStats = {};
    for (const c of cols) {
      let filled = 0;
      try {
        const row = all(handle, `SELECT SUM(CASE WHEN "${c.name}" IS NOT NULL AND TRIM(CAST("${c.name}" AS TEXT)) <> '' THEN 1 ELSE 0 END) AS n FROM "${t.name}"`)[0];
        filled = Number((row || {}).n || 0);
      } catch { filled = 0; }
      colStats[c.name] = { type: c.type, filled, filledPct: total > 0 ? +(filled / total * 100).toFixed(1) : 0 };
      console.log(`   ${c.name.padEnd(28)} ${String(c.type).padEnd(10)} ${pct(filled, total).padStart(7)}  (${fmt(filled)}/${fmt(total)})`);
    }
    report.tables[t.name] = { type: t.type, rows: total, columns: colStats };
    if (samples > 0 && total > 0) {
      console.log('   -- sample rows --');
      const rows = all(handle, `SELECT * FROM "${t.name}" LIMIT ${samples}`);
      rows.forEach((r) => console.log('   ', JSON.stringify(r)));
    }
    console.log('');
  }

  if (indexes.length) {
    console.log('── indexes');
    indexes.forEach((i) => console.log(`   ${i.tbl_name}: ${i.name}`));
    report.indexes = indexes;
  }

  if (jsonOut) {
    fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2));
    console.log(`\nJSON written to ${jsonOut}`);
  }
  console.log('\nDone — read-only, nothing was written to the catalogue file.');
}

try { main(); } catch (e) {
  console.error('Inspector failed:', e && e.message ? e.message : e);
  process.exit(1);
}
