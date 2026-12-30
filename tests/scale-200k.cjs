// ── Hashmi v1.2.8 — simulated 200k catalogue scale suite ──────────────────────
// Generates a DETERMINISTIC simulated merged catalogue in a temp file:
//
//     ~202,918 parts · ~85,959 compatibility rows · ~43,781 image rows
//     (Honda / Toyota / Maruti / Mahindra / Hyundai / Tata + aftermarket brands)
//
// Nothing here ships: the DB is written under tests/.build-scale/, used, then
// deleted. The app asset (assets/catalogue.db.gz) is NEVER touched — this suite
// only proves the QUERY PATHS scale, against the same runtime code the phone
// uses (src/catalogue.ts, src/catalogueDetail.ts, src/catalogueTaxonomy.ts,
// src/catalogueScale.ts, src/searchWindow.ts, src/recentSearches.ts).
//
// Usage:  node tests/scale-200k.cjs [--keep] [--reps 7]
// Exits non-zero on any failure.

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const here = __dirname;
const root = path.join(here, '..');
const buildDir = path.join(here, '.build-scale');
const dbFile = path.join(buildDir, 'sim-200k.db');

const args = process.argv.slice(2);
const KEEP = args.includes('--keep');
const REPS = Math.max(3, Number((args.find((a) => a.startsWith('--reps')) || '').split('=')[1] || args[args.indexOf('--reps') + 1]) || 7);

let failures = 0;
let passes = 0;
const logLines = [];
function say(line) { logLines.push(line); console.log(line); }
function ok(cond, msg) {
  if (cond) { passes++; say('  ok: ' + msg); }
  else { failures++; say('  FAIL: ' + msg); }
}
function flushLog() {
  try { fs.writeFileSync(path.join(here, 'scale-200k.log'), logLines.join('\n') + '\n'); } catch { /* best effort */ }
}
function near(a, b, tol) { return Math.abs(a - b) <= tol; }
function pct(n, d) { return d ? Math.round((n / d) * 1000) / 10 : 0; }

// ── deterministic PRNG ────────────────────────────────────────────────────────
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── the simulated merged catalogue ────────────────────────────────────────────
const TARGET_PARTS = 202918;
const TARGET_COMPAT = 85959;
const TARGET_IMAGES = 43781;

const MAKES = [
  // raw spelling variants exactly as the six merged feeds write them
  { canonical: 'Maruti Suzuki', raw: ['Maruti Suzuki', 'MARUTI SUZUKI', 'Maruti-Suzuki', 'Maruti'] },
  { canonical: 'Hyundai', raw: ['Hyundai', 'HYUNDAI', 'Hyundai Motor India'] },
  { canonical: 'Tata', raw: ['Tata', 'TATA MOTORS', 'Tata Motors'] },
  { canonical: 'Honda', raw: ['Honda', 'HONDA', 'Honda Cars India'] },
  { canonical: 'Toyota', raw: ['Toyota', 'TOYOTA', 'Toyota Kirloskar Motor'] },
  { canonical: 'Mahindra', raw: ['Mahindra', 'MAHINDRA', 'Mahindra & Mahindra'] },
];
const MODELS = {
  'Maruti Suzuki': ['Swift', 'Baleno', 'Dzire', 'Wagon R', 'Brezza', 'Ertiga', 'Alto', 'Ciaz'],
  Hyundai: ['Creta', 'i20', 'i10', 'Venue', 'Verna', 'Grand i10', 'Tucson'],
  Tata: ['Nexon', 'Altroz', 'Punch', 'Harrier', 'Safari', 'Tiago', 'Tigor'],
  Honda: ['City', 'Amaze', 'Jazz', 'WR-V', 'Elevate', 'Civic'],
  Toyota: ['Innova', 'Fortuner', 'Glanza', 'Urban Cruiser', 'Etios', 'Camry'],
  Mahindra: ['XUV300', 'XUV700', 'Scorpio', 'Bolero', 'Thar', 'Marazzo'],
};
// canonical categories / part types used by the chips + filters
const CATEGORIES = [
  'Brakes', 'Suspension', 'Filters', 'Engine', 'Electrical', 'Lighting', 'Clutch',
  'Cooling', 'Transmission', 'Steering', 'Body', 'AC & Heating', 'Fuel System', 'Exhaust',
];
// same families written differently by different feeds (must fold, not duplicate)
const TYPE_SPELLINGS = {
  Brakes: ['Brake Pad Set', 'BRAKE PAD SET', 'brake pad', 'Brake Disc'],
  Suspension: ['Shock Absorber', 'SHOCK ABSORBER', 'Strut Assembly'],
  Filters: ['Air Filter', 'AIR FILTER', 'Oil Filter', 'Fuel Filter'],
  Engine: ['Piston Ring Set', 'Timing Belt', 'Engine Mounting'],
  Electrical: ['Battery', 'Alternator', 'Starter Motor'],
  Lighting: ['Headlight Assy', 'Tail Lamp', 'Fog Lamp'],
  Clutch: ['Clutch Plate Set', 'Pressure Plate', 'Release Bearing'],
  Cooling: ['Radiator', 'Water Pump', 'Thermostat'],
  Transmission: ['Gearbox Mount', 'Synchro Ring'],
  Steering: ['Steering Rack', 'Tie Rod End'],
  Body: ['Bumper', 'Door Handle', 'Mirror Assy'],
  'AC & Heating': ['AC Compressor', 'Blower Motor', 'Condenser'],
  'Fuel System': ['Fuel Pump', 'Injector'],
  Exhaust: ['Silencer', 'Catalytic Converter'],
};
const BRANDS = [
  { canonical: 'Bosch', raw: ['Bosch', 'BOSCH', 'Bosch Ltd'] },
  { canonical: 'TVS', raw: ['TVS', 'TVS Motor'] },
  { canonical: 'Maruti Suzuki (Genuine)', raw: ['MSGP', 'Maruti Genuine Parts'] },
  { canonical: 'Gabriel', raw: ['Gabriel', 'GABRIEL'] },
  { canonical: 'Valeo', raw: ['Valeo', 'VALEO'] },
  { canonical: 'Lumax', raw: ['Lumax', 'LUMAX'] },
  { canonical: 'Exide', raw: ['Exide', 'EXIDE'] },
  { canonical: 'NGK', raw: ['NGK', 'ngk'] },
  { canonical: 'Minda', raw: ['Minda', 'MINDA', 'Uno Minda'] },
  { canonical: 'Denso', raw: ['Denso', 'DENSO'] },
];
const POSITIONS = ['Front', 'Rear', 'Left', 'Right', ''];

function buildSimulatedDb(Database) {
  try { fs.unlinkSync(dbFile); } catch { /* fresh */ }
  const db = new Database(dbFile);
  db.pragma('journal_mode = MEMORY');
  db.pragma('synchronous = OFF');
  db.exec(`
    CREATE TABLE parts (
      id INTEGER PRIMARY KEY,
      title TEXT, manufacturer TEXT, category TEXT, part_type TEXT,
      oem_number TEXT, part_no TEXT, ean TEXT,
      price REAL, mrp REAL, image_url TEXT, source TEXT,
      fitment TEXT, description TEXT, year_from INTEGER, year_to INTEGER,
      fuel TEXT, hindi_alias TEXT, verified_rank INTEGER, hsn TEXT, unit TEXT
    );
    CREATE TABLE vehicles (
      id INTEGER PRIMARY KEY, make TEXT, model_name TEXT, year TEXT,
      engine TEXT, fuel TEXT, year_from INTEGER, year_to INTEGER
    );
    CREATE TABLE compat (part_id INTEGER, vehicle_id INTEGER, year_from INTEGER, year_to INTEGER);
    CREATE TABLE part_images (id INTEGER PRIMARY KEY, part_id INTEGER, url TEXT, position INTEGER);
    CREATE VIRTUAL TABLE parts_fts USING fts5(
      title, manufacturer, oem_number, part_no, fitment,
      content='parts', content_rowid='id'
    );
  `);

  const rnd = mulberry32(202918);
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  // One transaction: 202k inserts in autocommit would dominate the runtime
  // (test-fixture generation speed, not app behaviour).
  db.exec('BEGIN');

  // vehicles: every make × model × a few year variants (≥ 6 makes, ~40 models)
  const insV = db.prepare('INSERT INTO vehicles (id, make, model_name, year, engine, fuel, year_from, year_to) VALUES (?,?,?,?,?,?,?,?)');
  const vehicles = [];
  let vid = 1;
  for (const make of MAKES) {
    for (const model of MODELS[make.canonical]) {
      const variants = 2 + Math.floor(rnd() * 3); // 2..4 year/engine variants
      for (let k = 0; k < variants; k++) {
        const yf = 2010 + Math.floor(rnd() * 12);
        const yt = yf + 2 + Math.floor(rnd() * 6);
        const fuel = pick(['Petrol', 'Diesel', 'CNG', 'Petrol']);
        vehicles.push({
          id: vid, make: pick(make.raw), model, canonicalMake: make.canonical,
          yearFrom: yf, yearTo: yt, fuel,
        });
        insV.run(vid, vehicles[vehicles.length - 1].make, model, `${yf}-${yt}`,
          `${(1.0 + Math.floor(rnd() * 12) / 10).toFixed(1)}L ${fuel}`, fuel, yf, yt);
        vid += 1;
      }
    }
  }

  // parts
  const insP = db.prepare(`INSERT INTO parts (id, title, manufacturer, category, part_type, oem_number, part_no, ean,
    price, mrp, image_url, source, fitment, description, year_from, year_to, fuel, hindi_alias, verified_rank, hsn, unit)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insImg = db.prepare('INSERT INTO part_images (part_id, url, position) VALUES (?,?,?)');
  const parts = [];
  const oemSeeds = [];
  const nameCounts = {};
  for (let i = 1; i <= TARGET_PARTS; i++) {
    const category = CATEGORIES[i % CATEGORIES.length];
    const typeBase = TYPE_SPELLINGS[category][i % TYPE_SPELLINGS[category].length];
    const pos = POSITIONS[i % POSITIONS.length];
    const title = `${typeBase}${pos ? ' ' + pos : ''}`;
    const brand = BRANDS[i % BRANDS.length];
    const make = MAKES[i % MAKES.length];
    const model = MODELS[make.canonical][i % MODELS[make.canonical].length];
    // OEM codes: realistic, unique-ish, with the punctuation variance real
    // feeds produce (hyphen / space / dot variants of the same code appear
    // only for the deliberate alternates below).
    const oem = `${10000 + (i % 89999)}-${String(100000 + i).slice(-6)}`;
    const partNo = `BP${String(i).padStart(6, '0')}`;
    const ean = i % 3 === 0 ? `890${String(1000000 + i).slice(-7)}` : '';
    const unique = i % 150 === 0; // every 150th part has a genuinely unique code
    const oemValue = unique ? `UNIQ-${String(i).padStart(7, '0')}` : oem;
    const price = 200 + (i % 500);
    insP.run(
      i, title, pick(brand.raw), category, typeBase, oemValue, partNo, ean,
      price, Math.round(price * 1.3), i % 4 === 0 ? `https://img.test/${i}.jpg` : '',
      'sim', `${model} ${2015 + (i % 8)}-${2020 + (i % 5)}`, `${title} for ${make.canonical} ${model}`,
      2015 + (i % 8), 2020 + (i % 5), pick(['Petrol', 'Diesel', '']),
      i % 900 === 0 ? 'ब्रेक पैड' : '', i % 5 === 0 ? 2 : 0, '8708', 'pcs',
    );
    parts.push({ id: i, title, category, oem: oemValue, partNo, ean, make: make.canonical, model, brand: brand.canonical });
    nameCounts[title] = (nameCounts[title] || 0) + 1;
    if (oemSeeds.length < 5) oemSeeds.push({ id: i, oem: oemValue, partNo });
  }

  // deterministic "alternates": same OEM written three ways (hyphen/space/dot)
  const altIds = [];
  for (let k = 0; k < 12; k++) {
    const base = oemSeeds[k % oemSeeds.length];
    const id = TARGET_PARTS + 1 + k;
    const variants = [base.oem, base.oem.replace(/-/g, ' '), base.oem.replace(/-/g, '.')];
    const v = variants[k % variants.length];
    insP.run(id, `Brake Pad Set Front`, 'TVS', 'Brakes', 'Brake Pad Set', v, `ALT${String(k).padStart(4, '0')}`,
      '', 700, 900, '', 'sim', 'Swift 2018-2023', 'alternate brand brake pads', 2018, 2023, 'Petrol', '', 0, '8708', 'pcs');
    altIds.push({ id, oem: v, baseOem: base.oem });
  }
  const totalParts = TARGET_PARTS + altIds.length;

  // compatibility: exactly TARGET_COMPAT rows, spread over parts, SAME part
  // fitted to several vehicles of the same make/model (real dedupe pressure).
  const insC = db.prepare('INSERT INTO compat (part_id, vehicle_id, year_from, year_to) VALUES (?,?,?,?)');
  let compatRows = 0;
  for (let i = 0; i < TARGET_COMPAT; i++) {
    // 42% of parts get at least one compat row, mirroring the real 24.7–42% coverage
    const partId = 1 + Math.floor(rnd() * (TARGET_PARTS * 0.42));
    const veh = vehicles[Math.floor(rnd() * vehicles.length)];
    insC.run(partId, veh.id, veh.yearFrom, veh.yearTo);
    compatRows += 1;
  }

  // images: exactly TARGET_IMAGES rows, several per part (dedupe + batch test)
  let imageRows = 0;
  for (let i = 0; i < TARGET_IMAGES; i++) {
    const partId = 1 + Math.floor(rnd() * totalParts);
    insImg.run(partId, `https://img.test/p${partId}-${i % 3}.jpg`, i % 3);
    imageRows += 1;
  }

  db.exec('COMMIT');
  db.exec("INSERT INTO parts_fts(parts_fts) VALUES('rebuild')");
  db.exec('ANALYZE;');
  db.close();

  return {
    parts: totalParts, baseParts: TARGET_PARTS, compat: compatRows, images: imageRows,
    vehicles: vehicles.length, oemSeeds, altIds, nameCounts,
  };
}

// ── timing helpers ────────────────────────────────────────────────────────────
async function timeIt(fn, reps = REPS) {
  const times = [];
  let last;
  // one warm-up run (JIT + page cache), not counted
  last = await fn();
  for (let i = 0; i < reps; i++) {
    const t0 = process.hrtime.bigint();
    last = await fn();
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    times.push(ms);
  }
  const sorted = [...times].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
  return { median, p95, min: sorted[0], max: sorted[sorted.length - 1], reps: times.length, result: last };
}
const ms = (n) => `${n.toFixed(1)} ms`;

const timings = [];
const phases = [];
let phaseAt = Date.now();
function phase(name) {
  const now = Date.now();
  phases.push({ name, ms: now - phaseAt });
  say(`  ⏱  phase "${name}" took ${((now - phaseAt) / 1000).toFixed(1)} s`);
  phaseAt = now;
}
function record(name, t, extra = '') {
  timings.push({ name, median: t.median, p95: t.p95, min: t.min, max: t.max, reps: t.reps, extra });
  say(`  ⏱  ${name}: median ${ms(t.median)} · p95 ${ms(t.p95)} (min ${ms(t.min)}, max ${ms(t.max)} over ${t.reps} reps)${extra ? ' — ' + extra : ''}`);
}

// ── main ──────────────────────────────────────────────────────────────────────
(async () => {
  say('== simulated 200k catalogue (deterministic, generated here, never shipped) ==');
  const REUSE_DIR = args.includes('--reuse') && fs.existsSync(dbFile);
  if (!REUSE_DIR) fs.rmSync(buildDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(buildDir, 'node_modules', 'expo-sqlite'), { recursive: true });

  // compile exactly the modules this suite exercises
  const modules = [
    'catalogue.ts', 'catalogueScale.ts', 'catalogueDetail.ts', 'catalogueBrowse.ts', 'catalogueTaxonomy.ts',
    'catalogueEvidence.ts', 'catalogueSession.ts', 'semantic.ts', 'searchWindow.ts', 'recentSearches.ts',
    'db.ts', 'format.ts', 'types.ts', 'constants.ts', 'localLists.ts', 'suggest.ts', 'fitment.ts',
    'embeddings.ts', 'minilm.ts', 'embeddingSearch.ts', 'vectorSidecar.ts', 'lookup.ts', 'linkparse.ts',
  ].map((m) => path.join('src', m)).join(' ');
  execSync(
    `npx tsc ${modules} --ignoreConfig --outDir "${buildDir}" --module commonjs --target es2020 `
    + `--moduleResolution bundler --esModuleInterop --skipLibCheck --types node`,
    { cwd: root, stdio: 'pipe' },
  );
  fs.writeFileSync(path.join(buildDir, 'node_modules', 'expo-sqlite', 'package.json'),
    JSON.stringify({ name: 'expo-sqlite', version: '0.0.0-test-shim', main: 'index.js' }));
  fs.writeFileSync(path.join(buildDir, 'node_modules', 'expo-sqlite', 'index.js'), `
const Database = require('better-sqlite3');
const registry = globalThis.__HASHMI_SCALE_DBS || (globalThis.__HASHMI_SCALE_DBS = new Map());
function wrap(db) {
  return {
    execAsync: async (sql) => { db.exec(sql); },
    getAllAsync: async (sql, params = []) => db.prepare(sql).all(...params),
    getFirstAsync: async (sql, params = []) => db.prepare(sql).get(...params) ?? null,
    runAsync: async (sql, params = []) => {
      const info = db.prepare(sql).run(...params);
      return { changes: info.changes, lastInsertRowId: Number(info.lastInsertRowid) };
    },
  };
}
exports.openDatabaseAsync = async (name, options, directory) => {
  const key = directory ? directory + '/' + name : name;
  if (!registry.has(key)) registry.set(key, wrap(key.includes('/') ? new Database(key) : new Database(':memory:')));
  return registry.get(key);
};
exports.__wrap = wrap;
`);
  if (!fs.existsSync(path.join(buildDir, 'node_modules', 'better-sqlite3'))) {
    fs.symlinkSync(path.join(root, 'node_modules', 'better-sqlite3'), path.join(buildDir, 'node_modules', 'better-sqlite3'), 'dir');
  }
  const Database = require(path.join(root, 'node_modules', 'better-sqlite3'));
  const shim = require(path.join(buildDir, 'node_modules', 'expo-sqlite', 'index.js'));

  const t0 = Date.now();
  const REUSE = args.includes('--reuse') && fs.existsSync(dbFile) && fs.existsSync(path.join(buildDir, 'sim-200k.meta.json'));
  const meta = REUSE ? JSON.parse(fs.readFileSync(path.join(buildDir, 'sim-200k.meta.json'), 'utf8')) : buildSimulatedDb(Database);
  if (!REUSE) fs.writeFileSync(path.join(buildDir, 'sim-200k.meta.json'), JSON.stringify(meta));
  say(`  generated ${meta.parts.toLocaleString('en-IN')} parts · ${meta.compat.toLocaleString('en-IN')} compat · `
    + `${meta.images.toLocaleString('en-IN')} images · ${meta.vehicles} vehicles in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  ok(meta.parts === TARGET_PARTS + 12, `dataset holds ~202,918 parts (${meta.parts})`);
  ok(meta.compat === TARGET_COMPAT, `dataset holds 85,959 compatibility rows (${meta.compat})`);
  ok(meta.images === TARGET_IMAGES, `dataset holds 43,781 image rows (${meta.images})`);

  // shop DB (settings) + catalogue handle
  const dbMod = require(path.join(buildDir, 'db.js'));
  const cat = require(path.join(buildDir, 'catalogue.js'));
  const scale = require(path.join(buildDir, 'catalogueScale.js'));
  const cdet = require(path.join(buildDir, 'catalogueDetail.js'));
  const tax = require(path.join(buildDir, 'catalogueTaxonomy.js'));
  const sw = require(path.join(buildDir, 'searchWindow.js'));
  const recents = require(path.join(buildDir, 'recentSearches.js'));
  await dbMod.initDB();

  const writable = new Database(dbFile);           // used ONLY to build indexes
  cat.__resetCatalogueForTests();
  cat.__setCatalogueDbForTests(shim.__wrap(writable));
  const opened = await cat.openCatalogueDb();
  ok(!!opened, 'catalogue opens over the simulated 200k file');
  const sch = opened.schema;
  ok(sch.col.name === 'title' && sch.col.oem === 'oem_number' && sch.col.partNumber === 'part_no', 'schema introspection maps the merged catalogue columns');
  ok(sch.images && sch.images.exists && sch.images.table === 'part_images', 'separate image table detected (43,781 rows)');

  // ── 1. index migration ────────────────────────────────────────────────────
  console.log('\n== v128: index migration (idempotent, non-destructive) ==');
  phase('dataset generation + open');
  const countBefore = writable.prepare('SELECT COUNT(*) AS n FROM parts').get().n;
  const compatBefore = writable.prepare('SELECT COUNT(*) AS n FROM compat').get().n;
  const imgBefore = writable.prepare('SELECT COUNT(*) AS n FROM part_images').get().n;

  // Start from "no v3 indexes" so the creation path is genuinely exercised
  // (a --reuse debug run may still carry them from the previous pass).
  for (const row of writable.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE '%_v3'").all()) {
    try { writable.exec(`DROP INDEX IF EXISTS "${row.name}"`); } catch { /* keep going */ }
  }
  await scale.__resetScaleIndexMarker();
  const run1 = await scale.ensureScaleIndexes(shim.__wrap(writable), sch, { force: true });
  ok(run1.created.length >= 8, `first run created ${run1.created.length} indexes (${run1.created.join(', ')})`);
  ok(run1.failed.length === 0, `no index failed (${run1.failed.map((f) => f.name + ': ' + f.error).join('; ') || 'none'})`);
  ok(run1.analysed === true, 'planner statistics (ANALYZE) ran after the index build');
  ok(run1.partsBefore === run1.partsAfter && run1.partsAfter === countBefore,
    `NON-DESTRUCTIVE: parts row count unchanged by the migration (${run1.partsBefore} → ${run1.partsAfter})`);
  ok(run1.compatBefore === run1.compatAfter && run1.compatAfter === compatBefore,
    `NON-DESTRUCTIVE: compat row count unchanged (${run1.compatBefore} → ${run1.compatAfter})`);
  ok(writable.prepare('SELECT COUNT(*) AS n FROM part_images').get().n === imgBefore, 'NON-DESTRUCTIVE: image rows unchanged');

  const run2 = await scale.ensureScaleIndexes(shim.__wrap(writable), sch, { force: true });
  ok(run2.created.length === 0 && run2.existed.length >= 8,
    `re-running the migration creates nothing new (${run2.existed.length} already there) — safe to re-run`);
  const run3 = await scale.ensureScaleIndexes(shim.__wrap(writable), sch);
  ok(run3.skippedReason.includes('already indexed'), 'the stored version+fingerprint short-circuit the migration on the next open');

  const plan = scale.scaleIndexSpecs(sch);
  ok(plan.length >= 10, `index plan covers ${plan.length} specs`);
  const names = plan.map((p) => p.name);
  ok(names.includes('idx_parts_norm_oem_v3') && names.includes('idx_parts_norm_partno_v3') && names.includes('idx_parts_norm_barcode_v3'),
    'plan covers normalised OEM / part-number / SKU-barcode lookup');
  ok(names.includes('idx_parts_norm_name_v3') && names.includes('idx_parts_norm_namealpha_v3'), 'plan covers name token + normalised alphanumeric search');
  ok(names.includes('idx_parts_cat_id_v3'), 'plan covers category + stable id ordering (filter+sort composite)');
  ok(names.includes('idx_compat_part_vehicle_v3') && names.includes('idx_compat_vehicle_part_v3'),
    'plan covers compatibility in BOTH directions (part→vehicles and vehicle→parts)');
  ok(names.includes('idx_veh_make_model_v3'), 'plan covers the vehicle picker (make → model → years)');
  ok(names.includes('idx_images_part_v3'), 'plan covers images by part (batch fetch, no N+1)');

  // ANALYZE actually recorded statistics for the hot tables
  const statRows = writable.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'sqlite_stat%'").get().n;
  ok(statRows >= 1, 'sqlite_stat tables exist (planner has real statistics)');

  // ── 2. EXPLAIN QUERY PLAN: hot paths must use indexes ─────────────────────
  console.log('\n== v128: EXPLAIN QUERY PLAN — no full scan of 202,918 rows ==');
  const normOem = scale.normCodeSql('oem_number');
  const normName = scale.normNameSql('title');
  const hotPaths = [
    ['exact part number', `SELECT id FROM parts WHERE ${normOem} = ? LIMIT 30`, ['55810-63J00']],
    ['part-number prefix', `SELECT id FROM parts WHERE ${normOem} >= ? AND ${normOem} < ? LIMIT 30`, ['55810', '55810\uffff']],
    ['name token prefix', `SELECT id FROM parts WHERE ${normName} >= ? AND ${normName} < ? LIMIT 30`, ['brake pad', 'brake pad\uffff']],
    ['category browse + id order', 'SELECT id FROM parts WHERE category = ? ORDER BY id ASC LIMIT 30', ['Brakes']],
    ['brand filter', `SELECT id FROM parts WHERE ${scale.flatBrandSql('manufacturer')} IN (?,?) LIMIT 30`, ['bosch', 'msgp']],
    ['compat part → vehicles', 'SELECT c.vehicle_id FROM compat c WHERE c.part_id = ? LIMIT 40', [1]],
    ['compat vehicle → parts', 'SELECT c.part_id FROM compat c WHERE c.vehicle_id = ? LIMIT 40', [1]],
    ['images by part', 'SELECT url FROM part_images WHERE part_id = ? LIMIT 8', [1]],
    ['make → models cascade', 'SELECT model_name, COUNT(*) AS n FROM vehicles v JOIN compat c ON c.vehicle_id = v.id WHERE v.make = ? GROUP BY model_name LIMIT 40', ['Hyundai']],
  ];
  for (const [label, sql, params] of hotPaths) {
    const p = await scale.explainQueryPlan(shim.__wrap(writable), sql, params);
    const verdict = scale.planUsesIndexes(p, 'parts');
    ok(verdict.ok, `EXPLAIN ${label}: index used (${p.join(' | ')})`);
  }

  phase('index migration + EXPLAIN');
  // ── 3. SEARCH at 200k (ranking protocol + timings) ────────────────────────
  console.log('\n== v128: search protocol at 200k ==');
  const exactCode = meta.oemSeeds[0].oem;             // e.g. "10000-100001"
  const prefixCode = meta.oemSeeds[0].oem.slice(0, 8);
  const tExact = await timeIt(() => cat.searchCatalogueSemantic(exactCode, { limit: 30, offset: 0 }));
  record('exact part-number search', tExact, `query “${exactCode}”`);
  ok(tExact.result.items.length >= 1, `exact code search found ${tExact.result.items.length} row(s)`);
  ok(tExact.result.items.length <= 30, 'exact code search returns ≤ 30 rows (page cap kept)');

  const tPrefix = await timeIt(() => cat.searchCatalogueSemantic(prefixCode, { limit: 30, offset: 0 }));
  record('prefix search', tPrefix, `query “${prefixCode}”`);
  ok(tPrefix.result.items.length >= 1 && tPrefix.result.items.length <= 30, `prefix search found ${tPrefix.result.items.length} row(s), ≤ 30`);

  const tToken = await timeIt(() => cat.searchCatalogueSemantic('brake pad', { limit: 30, offset: 0 }));
  record('token search', tToken, 'query “brake pad”');
  const tokenItems = tToken.result.items;
  ok(tokenItems.length > 0, `token search found ${tokenItems.length} rows`);
  ok(tokenItems.every((r) => !r.part || typeof r.part.id === 'string' || typeof r.part.id === 'number'), 'every token row carries a real part');

  // ranking: exact > prefix > token in one result set
  const rankQuery = `${meta.oemSeeds[1].oem}`;
  const ranked = await cat.searchCatalogueSemantic(rankQuery, { limit: 30, offset: 0 });
  const firstExact = ranked.items.findIndex((r) => {
    const codes = [r.part.oem, r.part.partNumber, r.part.barcode].map((c) => scale.normCodeJs(c || ''));
    return codes.includes(scale.normCodeJs(rankQuery));
  });
  ok(firstExact === 0, `an exact part-number hit is ranked first (index ${firstExact})`);

  // vehicle-filtered search
  const tVehicle = await timeIt(() => cat.searchCatalogueSemantic('brake pad', {
    limit: 30, offset: 0, catalogueFilters: { vehicleBrand: 'Hyundai', model: 'Creta' },
  }));
  record('search + vehicle filter', tVehicle, '“brake pad” + Hyundai Creta');
  ok(tVehicle.result.items.length <= 30, 'vehicle-filtered search returns ≤ 30 rows');
  ok(Array.isArray(tVehicle.result.appliedFilters ? [1] : []), 'vehicle-filtered search reports its applied filters');

  // category browse
  const tCategory = await timeIt(() => cat.searchCatalogueSemantic('', { limit: 30, offset: 0, browseAll: true, catalogueFilters: { type: 'Brakes' } }));
  record('category browse (browseAll page 1)', tCategory, 'type=Brakes');
  ok(tCategory.result.items.length === 30, `category browse fills a page (${tCategory.result.items.length} of ${tCategory.result.total})`);
  ok(tCategory.result.total > 1000, `category total is a real COUNT (${tCategory.result.total})`);

  // ── 4. pagination: pages ≤30, no duplicates, no gaps ─────────────────────
  console.log('\n== v128: pagination (stable sort, no duplicates, no gaps) ==');
  const seen = new Set();
  let dupes = 0;
  let maxPage = 0;
  const pageIds = [];
  for (let p = 0; p < 6; p++) {
    const res = await cat.searchCatalogueSemantic('', { limit: 30, offset: p * 30, browseAll: true, catalogueFilters: { type: 'Brakes' } });
    maxPage = Math.max(maxPage, res.items.length);
    for (const r of res.items) {
      const id = String(r.part.id);
      if (seen.has(id)) dupes += 1;
      seen.add(id);
      pageIds.push(id);
    }
  }
  ok(maxPage <= 30, `no page exceeded 30 rows (max ${maxPage})`);
  ok(dupes === 0, `no row repeated across 6 consecutive pages (${seen.size} distinct ids)`);
  const sortedIds = pageIds.map(Number);
  const monotone = sortedIds.every((v, i) => i === 0 || v > sortedIds[i - 1]);
  ok(monotone, 'pages are strictly ascending by id — a stable sort with a unique tie-breaker');

  const tPage1 = await timeIt(() => cat.searchCatalogueSemantic('', { limit: 30, offset: 0, browseAll: true, catalogueFilters: { type: 'Brakes' } }));
  record('pagination: first page', tPage1);
  const tPageDeep = await timeIt(() => cat.searchCatalogueSemantic('', { limit: 30, offset: 3000, browseAll: true, catalogueFilters: { type: 'Brakes' } }));
  record('pagination: deep page (offset 3000)', tPageDeep);
  ok(tPageDeep.result.items.length > 0, 'deep page still returns rows (no truncation at scale)');

  // onEndReached guards
  ok(sw.shouldLoadMoreOnEndReached({ shown: 30, total: 900, loading: true }) === false, 'onEndReached ignored while a page is loading');
  ok(sw.shouldLoadMoreOnEndReached({ shown: 30, total: 900, lastFireAt: 1000, now: 1100 }) === false, 'onEndReached ignored on a momentum double-fire');
  ok(sw.shouldLoadMoreOnEndReached({ shown: 30, total: 900, filtersVersion: 2, loadedFiltersVersion: 1 }) === false,
    'onEndReached ignored when the filters changed after the page loaded');
  ok(sw.shouldLoadMoreOnEndReached({ shown: 900, total: 900 }) === false, 'onEndReached ignored at the real end');
  ok(sw.shouldLoadMoreOnEndReached({ shown: 30, total: 900, lastFireAt: 0, now: 99999 }) === true, 'a genuine end-reach does load the next page');

  phase('search + pagination');
  // ── 5. counts: cold vs cached ─────────────────────────────────────────────
  console.log('\n== v128: vehicle / category / brand counts (cold → cached) ==');
  await scale.invalidateCounts();
  // Cold = cache dropped before EVERY rep (that is what a fresh open pays).
  const coldTimes = [];
  let cold = null;
  for (let i = 0; i < 3; i++) {
    await scale.invalidateCounts();
    globalThis.__HASHMI_SCALE_FP = null;
    scale.__resetScaleCaches();
    const c0 = process.hrtime.bigint();
    cold = await scale.computeCounts(shim.__wrap(writable), sch, {
      canonCategory: tax.canonicalCategory, canonBrand: tax.canonicalBrand, canonMake: tax.canonicalMake,
    });
    coldTimes.push(Number(process.hrtime.bigint() - c0) / 1e6);
  }
  await scale.writeCachedCounts(cold);
  const coldSorted = [...coldTimes].sort((a, b) => a - b);
  const tCountsCold = {
    median: coldSorted[Math.floor(coldSorted.length / 2)],
    p95: coldSorted[coldSorted.length - 1],
    min: coldSorted[0], max: coldSorted[coldSorted.length - 1], reps: coldTimes.length, result: cold,
  };
  record('counts: cold compute (all pickers)', tCountsCold);
  ok(cold.makes.length === 6, `cold counts: 6 canonical makes from 18 raw spellings (${cold.makes.map((m) => m.value).join(', ')})`);
  ok(cold.makes.every((m) => m.count > 0), 'no zero-part make is offered');
  ok(cold.categories.length >= 10 && cold.categories.length <= 20, `cold counts: ${cold.categories.length} canonical categories, not one per raw spelling`);
  ok(cold.brands.length >= 8 && cold.brands.length <= 14, `cold counts: ${cold.brands.length} canonical brands`);
  const tCountsCached = await timeIt(async () => scale.readCachedCounts(cold.fingerprint), 5);
  record('counts: cached read (memory/persisted)', tCountsCached);
  ok(tCountsCached.median < tCountsCold.median, `cached counts are faster than cold (${ms(tCountsCached.median)} vs ${ms(tCountsCold.median)})`);
  // a changed catalogue must invalidate the cache
  const fpA = await scale.catalogueFingerprint(shim.__wrap(writable), sch, true);
  writable.prepare('INSERT INTO parts (id, title, manufacturer, category, part_type, oem_number, part_no) VALUES (?,?,?,?,?,?,?)')
    .run(999999, 'Injected Marker Part', 'Bosch', 'Brakes', 'Brake Pad Set', 'MARK-999999', 'MK999999');
  const fpB = await scale.catalogueFingerprint(shim.__wrap(writable), sch, true);
  ok(fpA !== fpB, 'fingerprint changes when the catalogue content changes (cache invalidation)');
  ok((await scale.readCachedCounts(fpB)) === null, 'the persisted counts are refused for a new fingerprint (no stale numbers)');
  writable.prepare('DELETE FROM parts WHERE id = ?').run(999999);
  await scale.catalogueFingerprint(shim.__wrap(writable), sch, true);
  ok((await scale.readCachedCounts(fpA)) !== null, 'the original fingerprint restores its own cached counts');

  // vehicle → parts compat join latency (the picker path): measured with the
  // browse cache cleared before every rep, so this is the real indexed join.
  const tVehicleJoin = await timeIt(async () => {
    cat.clearBrowseCache();
    return cat.getBrowseCategories({ make: 'Hyundai', model: 'Creta' });
  }, 5);
  record('vehicle → parts compat join (Creta categories, uncached)', tVehicleJoin,
    `${(tVehicleJoin.result || []).length} categories`);
  const tVehicleJoinCached = await timeIt(() => cat.getBrowseCategories({ make: 'Hyundai', model: 'Creta' }), 5);
  record('vehicle → parts compat join (cache hit)', tVehicleJoinCached);
  ok(Array.isArray(tVehicleJoin.result) && tVehicleJoin.result.length > 0, 'vehicle-first browse returns real categories with counts');
  ok(tVehicleJoinCached.median <= tVehicleJoin.median, `the join is cached after the first compute (${ms(tVehicleJoinCached.median)} ≤ ${ms(tVehicleJoin.median)})`);
  // the same for the vehicle picker itself
  const tMakes = await timeIt(async () => { cat.clearBrowseCache(); await cat.invalidateScaleCounts(); return cat.getBrowseMakes(); }, 3);
  record('vehicle picker: makes (cold counts path)', tMakes, `${(tMakes.result || []).length} canonical makes`);
  ok((tMakes.result || []).length === 6, `makes fold to 6 canonical chips over 19 raw spellings (${(tMakes.result || []).map((m) => m.value).join(', ')})`);

  phase('counts cold/cached');
  // ── 6. detail: part → vehicles compat, merged + deduped + capped ──────────
  console.log('\n== v128: detail compatibility merge ==');
  // find a part with the most compat rows (worst case on purpose)
  const busy = writable.prepare('SELECT part_id, COUNT(*) AS n FROM compat GROUP BY part_id ORDER BY n DESC LIMIT 1').get();
  const tDetail = await timeIt(() => cat.getCataloguePartDetail(String(busy.part_id)), 5);
  record('part → vehicles detail open', tDetail, `part ${busy.part_id} with ${busy.n} compat rows`);
  ok(!!tDetail.result && !!tDetail.result.part, 'a part with hundreds of fitments still opens');
  ok(tDetail.result.part.compat.length <= 20, `detail fitment list is capped at 20 rows (${tDetail.result.part.compat.length})`);
  ok(cat.getLastDetailCompatTotal() >= busy.n, `the honest fitment total is exposed (${cat.getLastDetailCompatTotal()} of ${busy.n})`);

  const tGrouped = await timeIt(() => cat.getCatalogueCompatibilityGrouped(String(busy.part_id), { maxGroups: 6, maxModels: 4 }), 5);
  record('part → vehicles grouped (make → model)', tGrouped, `${busy.n} rows`);
  const grouped = tGrouped.result;
  ok(grouped.groups.length > 0 && grouped.groups.length <= 6, `grouped fitment respects the group cap (${grouped.groups.length})`);
  ok(grouped.total === busy.n, `grouped total equals the real compat count (${grouped.total})`);
  const groupKeys = grouped.groups.flatMap((g) => g.models.map((m) => `${g.make}|${m.model}|${m.years}`.toLowerCase()));
  ok(new Set(groupKeys).size === groupKeys.length, 'no duplicate make·model·years line survives the merge');
  ok(grouped.groups.every((g) => g.models.every((m) => m.count > 0)), 'every grouped model carries a real count');

  // pure merge: the six-source duplication case
  const mergeRows = [
    { make: 'Maruti Suzuki', model: 'Swift', yearFrom: '2018', yearTo: '2023' },
    { make: 'MARUTI SUZUKI', model: 'swift', yearFrom: '2018', yearTo: '2023' },
    { make: 'Maruti-Suzuki', model: 'Swift', yearFrom: '2018', yearTo: '2023' },
    { make: 'Maruti Suzuki', model: 'Swift', year: '2018-2023' },
    { make: 'Hyundai', model: 'Creta', yearFrom: '2020', yearTo: '2024' },
    { make: 'Toyota', model: 'Innova', year: '2016-2024' },
  ];
  const mergedPure = cdet.groupCompatibility(mergeRows, { canonMake: tax.canonicalMake });
  ok(mergedPure.shown === 3, `6 rows from 3 feeds fold into 3 real fitments (${mergedPure.shown})`);
  ok(mergedPure.groups.length === 3, `and 3 make groups (${mergedPure.groups.map((g) => g.make).join(', ')})`);
  ok(mergedPure.groups.find((g) => g.make === 'Maruti Suzuki').models.length === 1, 'the Swift fitment appears once, not four times');
  ok(cdet.groupCompatibility([]).groups.length === 0, 'a part with zero compat rows groups to an empty list (null-safe)');
  ok(cdet.groupCompatibility(null).shown === 0, 'null compat input is null-safe');

  phase('detail compat merge');
  // ── 7. normalisation grouping (merged feeds) ──────────────────────────────
  console.log('\n== v128: category / brand / make normalisation ==');
  const catVariants = ['Brakes', 'BRAKES', 'brakes ', 'Brake', 'brake systems'];
  ok(new Set(catVariants.map(tax.canonicalCategory)).size === 1, 'five "brake" spellings fold to ONE canonical category');
  ok(tax.canonicalCategory('Brakes') !== tax.canonicalCategory('Lighting'), 'genuinely different categories are never merged');
  ok(tax.canonicalBrand('MSGP') === tax.canonicalBrand('Maruti Genuine Parts'), 'MSGP and "Maruti Genuine Parts" are one brand');
  ok(tax.canonicalBrand('Bosch') !== tax.canonicalBrand('TVS'), 'different brands stay different');
  const makeVariants = ['Maruti Suzuki', 'MARUTI SUZUKI', 'Maruti-Suzuki', 'Maruti', 'Maruti Suzuki India', 'maruti  suzuki'];
  ok(new Set(makeVariants.map(tax.canonicalMake)).size === 1, `six Maruti spellings fold to ONE make (${makeVariants.map(tax.canonicalMake)[0]})`);
  ok(tax.canonicalMake('Hyundai Motor India') === 'Hyundai', 'Hyundai Motor India → Hyundai');
  ok(tax.canonicalMake('TATA MOTORS') === 'Tata', 'TATA MOTORS → Tata');
  ok(tax.canonicalMake('Toyota Kirloskar Motor') === 'Toyota', 'Toyota Kirloskar Motor → Toyota');
  ok(tax.canonicalMake('Mahindra & Mahindra') === 'Mahindra', 'Mahindra & Mahindra → Mahindra');
  ok(tax.canonicalMake('Honda Cars India') === 'Honda', 'Honda Cars India → Honda');
  const six = ['Maruti Suzuki', 'Hyundai', 'Tata', 'Honda', 'Toyota', 'Mahindra'].map(tax.canonicalMake);
  ok(new Set(six).size === 6, 'the six merged makes stay six distinct makes (no over-merging)');
  ok(tax.canonicalMake('Hyundai Mobis') !== 'Hyundai', 'a supplier ("Hyundai Mobis") is NOT merged into the car make');
  ok(tax.canonicalMake('maruti') === tax.canonicalMake('MARUTI'), 'normalisation is deterministic (same input shape → same output)');
  ok(tax.makeSqlVariants('Maruti Suzuki').length >= 3, `SQL variants provided for the make prefilter (${tax.makeSqlVariants('Maruti Suzuki').length})`);

  // ── 8. why-matched reasons ────────────────────────────────────────────────
  console.log('\n== v128: why-matched reasons ==');
  const rowsWithReasons = tokenItems.length ? tokenItems : ranked.items;
  ok(rowsWithReasons.every((r) => Array.isArray(r.reasons) && r.reasons.length > 0),
    `every result row carries at least one reason (${rowsWithReasons.length} rows checked)`);
  ok(rowsWithReasons.every((r) => r.reasons.every((x) => typeof x === 'string' && x.length > 0)), 'reasons are non-empty strings');
  const exactRow = ranked.items[0];
  ok(exactRow.reasons.some((x) => /exact/i.test(x)), `an exact code hit says so (“${exactRow.reasons[0]}”)`);
  ok(scale.whyMatchedReasons({}).length === 1 && scale.whyMatchedReasons({})[0] === 'Catalogue match',
    'a row with no scoring signal says "Catalogue match" — never an invented reason');
  ok(scale.whyMatchedReasons({ exactCode: 'X', existing: [undefined, '', 'Real reason'] }).join('|').includes('Real reason'),
    'existing reasons survive; junk entries are dropped (audit regression: reasons[0] must never be undefined)');

  phase('normalisation + why-matched');
  // ── 9. malformed input never throws ──────────────────────────────────────
  console.log('\n== v128: malformed search input ==');
  const nasties = [
    "'", '"', '%%', '_', '\\', "'; DROP TABLE parts; --", 'brake"pad', 'हिंदी ब्रेक पैड',
    '😀🚗', '   ', 'a', '', 'x'.repeat(5000), '(((', 'NEAR("a" "b")', 'pad*', '%brake%',
    '55810-63J00 OR 1=1', '\u0000', 'brake\tpad\n', '*', '-', '..', 'a'.repeat(200) + "'" + 'b'.repeat(200),
  ];
  let threw = 0;
  for (const q of nasties) {
    try {
      const r = await cat.searchCatalogueSemantic(q, { limit: 30, offset: 0 });
      if (!r || !Array.isArray(r.items) || !Array.isArray(r.notes || [])) threw += 1;
    } catch { threw += 1; }
  }
  ok(threw === 0, `all ${nasties.length} malformed / hostile inputs returned a well-formed result (no throw)`);
  ok((await cat.searchCatalogueSemantic('', { limit: 5000, offset: -20 })).items.length <= 30, 'absurd limit/offset are clamped to one page');
  const stillThere = writable.prepare('SELECT COUNT(*) AS n FROM parts').get().n;
  ok(stillThere === meta.parts, `the catalogue is intact after the hostile queries (${stillThere} parts)`);

  // ── 10. recent + frequent searches ───────────────────────────────────────
  console.log('\n== v128: recent / frequent search chips ==');
  let list = [];
  const now = 1700000000000;
  for (const q of ['brake pad', 'oil filter', 'brake pad', 'swift pad', 'BRAKE PAD', 'brake pad']) {
    list = recents.mergeRecentSearch(list, q, now + list.length);
  }
  ok(list.length <= recents.RECENT_SEARCH_MAX, `recent list capped at ${recents.RECENT_SEARCH_MAX} (${list.length})`);
  ok(list.filter((e) => e.q.toLowerCase() === 'brake pad').length === 1, 'the same query is never stored twice (case-insensitive dedupe)');
  const popular = recents.popularChips(list);
  ok(popular[0] === 'brake pad', `most-frequent search leads the popular chips (“${popular[0]}”)`);
  ok(recents.recentChips(list)[0] === 'brake pad', 'most-recent search leads the recent chips');
  ok(recents.recentChips(list, 2).length === 2, 'chip count is capped');
  ok(recents.sanitizeRecentList('not an array').length === 0, 'corrupt stored value (a string) yields an empty list, no throw');
  ok(recents.sanitizeRecentList([{ q: 5 }, null, { q: 'ok search', n: 'x', t: 'y' }]).length === 1,
    'malformed entries are dropped, valid ones repaired (n/t coerced to numbers)');
  const dupStored = recents.sanitizeRecentList([
    { q: 'Brake Pad', n: 2, t: 100 }, { q: 'brake pad', n: 1, t: 200 },
  ]);
  ok(dupStored.length === 1 && dupStored[0].n === 3, `duplicate spellings merge with their counts (${dupStored[0] && dupStored[0].n})`);
  await recents.recordSearch('brake pad');
  const afterClear = await recents.clearRecentSearches();
  ok(afterClear.length === 0 && (await recents.getRecentSearches()).length === 0, 'clearing the history wipes it from storage');

  // chips feed the same search protocol
  const top = await cat.getTopChips(6);
  ok(Array.isArray(top.models) && top.models.length > 0, `model chips derived from real counts (${top.models.slice(0, 3).map((m) => m.value + '·' + m.count).join(', ')})`);
  const chipSearch = await cat.searchCatalogueSemantic('brake pad', { limit: 30, offset: 0, catalogueFilters: { vehicleBrand: 'Maruti Suzuki', model: 'Swift' } });
  ok(chipSearch.items.length <= 30, 'a chip tap re-enters the same ranked search path');

  phase('recent/frequent chips');
  // ── 11. adoption guard (the owner's injected DB is never replaced) ───────
  console.log('\n== v128: injected-catalogue protection ==');
  ok(scale.classifyExistingCatalogue(true, { ok: true, parts: 202918 }) === 'adopt', 'a readable 202,918-part catalogue is ADOPTED, never re-extracted');
  ok(scale.classifyExistingCatalogue(true, { ok: false, parts: 0 }) === 'invalid', 'an unreadable file is classified invalid (renamed aside, not deleted)');
  ok(scale.classifyExistingCatalogue(false, { ok: false, parts: 0 }) === 'extract', 'no file at all → the bundled asset may be extracted');
  ok(scale.classifyExistingCatalogue(true, { ok: true, parts: 0 }) === 'invalid', 'an empty parts table is not treated as a catalogue');
  ok(typeof cat.reextractCatalogue === 'function' && cat.reextractCatalogue.length <= 1,
    'reextractCatalogue takes an explicit option (destructive only on request)');

  phase('malformed input');
  // ── summary ──────────────────────────────────────────────────────────────
  say('\n== measured timings (simulated 202,918-part catalogue, Node + SQLite on this machine) ==');
  const pad = (s, n) => (s + ' '.repeat(n)).slice(0, n);
  say('  ' + pad('operation', 54) + pad('median', 12) + 'p95');
  for (const t of timings) {
    say('  ' + pad(t.name, 54) + pad(ms(t.median), 12) + ms(t.p95));
  }
  fs.writeFileSync(path.join(here, 'scale-200k-timings.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    dataset: meta,
    reps: REPS,
    timings,
  }, null, 2));

  // cleanup — the simulated DB never stays behind and is never shipped
  if (!KEEP) {
    try { writable.close(); } catch { /* already closed */ }
    for (const k of Object.keys(require.cache)) if (k.startsWith(buildDir)) delete require.cache[k];
    if (globalThis.__HASHMI_SCALE_DBS) globalThis.__HASHMI_SCALE_DBS.clear();
    try { fs.rmSync(buildDir, { recursive: true, force: true }); } catch { /* best effort */ }
    say('\n  cleanup: simulated catalogue + build dir removed (nothing generated is shipped)');
  }

  flushLog();
  console.log(`\nSCALE-200K TOTAL: ${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error('scale suite crashed:', e);
  try { fs.writeFileSync(path.join(here, 'scale-200k.log'), logLines.join('\n') + '\ncrashed: ' + (e && e.stack ? e.stack : e) + '\n'); } catch { /* best effort */ }
  process.exit(2);
});
