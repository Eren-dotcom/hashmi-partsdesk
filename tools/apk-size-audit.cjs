#!/usr/bin/env node
/*
 * apk-size-audit.cjs — v1.2.7 size audit for Hashmi.
 *
 * The complaint was “APK 303 MB”. We cannot measure that number here (the
 * release binary is built on the owner's machine and the real catalogue asset +
 * the int8 ONNX model are not in the source ZIP), so this tool does two honest
 * things and NOTHING else:
 *
 *   1. MEASURES the artefact the owner points at, if they have one:
 *        node tools/apk-size-audit.cjs path/to/app.apk
 *        node tools/apk-size-audit.cjs path/to/app.aab
 *      It reads the ZIP central directory and prints the real byte breakdown by
 *      category: native libs per ABI, assets, bundled JS/Hermes bytecode,
 *      resources, dex, fonts, models. Every number comes from the file.
 *
 *   2. READS the repo config and reports which size knobs are currently set,
 *      so the report can quote the exact settings instead of hoping.
 *
 * It never estimates a byte count it did not read. When there is no artefact it
 * says so and exits 0 with the config section only.
 *
 * Zip reading is done by hand (no dependencies) so this runs anywhere Node runs.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const REPO = path.resolve(__dirname, '..');

// ── minimal zip central-directory reader ────────────────────────────────────
function readZipEntries(buf) {
  // Locate End Of Central Directory (0x06054b50) from the tail.
  const maxBack = Math.min(buf.length, 0xffff + 22);
  let eocd = -1;
  for (let i = buf.length - 22; i >= buf.length - maxBack && i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip (no end-of-central-directory record)');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const rawSize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    entries.push({ name, method, compSize, rawSize });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

const CATEGORIES = [
  { key: 'lib-arm64', test: (n) => /^lib\/arm64-v8a\//.test(n) },
  { key: 'lib-armeabi-v7a', test: (n) => /^lib\/armeabi-v7a\//.test(n) },
  { key: 'lib-x86', test: (n) => /^lib\/x86\//.test(n) },
  { key: 'lib-x86_64', test: (n) => /^lib\/x86_64\//.test(n) },
  { key: 'lib-other', test: (n) => /^lib\//.test(n) },
  { key: 'onnx-model', test: (n) => /\.onnx$/i.test(n) },
  { key: 'catalogue-db', test: (n) => /catalogue.*\.(db|db\.gz|sqlite)$/i.test(n) },
  { key: 'js-bundle', test: (n) => /\.(hbc|jsbundle|bundle)$/i.test(n) || /assets\/.*index\.android\.bundle$/.test(n) },
  { key: 'dex', test: (n) => /^classes.*\.dex$/.test(n) || /\.dex$/.test(n) },
  { key: 'resources', test: (n) => /^res\//.test(n) },
  { key: 'assets-other', test: (n) => /^assets\//.test(n) },
  { key: 'fonts', test: (n) => /\.(ttf|otf)$/i.test(n) },
  { key: 'signature', test: (n) => /^META-INF\//.test(n) },
];

function classify(name) {
  for (const c of CATEGORIES) if (c.test(name)) return c.key;
  return 'other';
}

function fmt(n) {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function auditArtefact(file) {
  const buf = fs.readFileSync(file);
  const entries = readZipEntries(buf);
  const totals = new Map();
  let raw = 0;
  let comp = 0;
  for (const e of entries) {
    const k = classify(e.name);
    const t = totals.get(k) || { raw: 0, comp: 0, n: 0 };
    t.raw += e.rawSize;
    t.comp += e.compSize;
    t.n += 1;
    totals.set(k, t);
    raw += e.rawSize;
    comp += e.compSize;
  }
  const rows = [...totals.entries()]
    .map(([key, v]) => ({ key, ...v, pct: comp ? (v.comp / comp) * 100 : 0 }))
    .sort((a, b) => b.comp - a.comp);
  return { file, bytes: buf.length, raw, comp, entries: entries.length, rows, list: entries };
}

function printArtefactReport(r, opts) {
  console.log(`\n=== ARTEFACT: ${path.basename(r.file)} ===`);
  console.log(`file on disk      : ${fmt(r.bytes)} (${r.bytes} bytes)`);
  console.log(`zip entries       : ${r.entries}`);
  console.log(`uncompressed total: ${fmt(r.raw)}`);
  console.log(`compressed total  : ${fmt(r.comp)}`);
  console.log('\nby category (compressed bytes actually stored in the archive):');
  for (const row of r.rows) {
    console.log(`  ${row.key.padEnd(18)} ${fmt(row.comp).padStart(10)}  ${row.pct.toFixed(1).padStart(5)}%  (${row.n} entries)`);
  }
  const abis = r.rows.filter((x) => x.key.startsWith('lib-') && x.comp > 0);
  if (abis.length > 1) {
    console.log('\nACTION: more than one ABI is present. Building arm64-v8a only removes the rest.');
    for (const a of abis) console.log(`  ${a.key}: ${fmt(a.comp)}`);
  }
  const biggest = r.rows.filter((x) => x.key === 'catalogue-db' || x.key === 'onnx-model' || x.key === 'assets-other');
  if (biggest.length) {
    console.log('\nLARGEST NON-CODE PAYLOADS (these are the real reason a 300 MB APK happens):');
    for (const b of biggest) console.log(`  ${b.key}: ${fmt(b.comp)} compressed / ${fmt(b.raw)} raw`);
  }
  if (opts && opts.verbose) {
    console.log('\ntop 25 entries by raw size:');
    for (const e of r.list.slice().sort((a, b) => b.rawSize - a.rawSize).slice(0, 25)) {
      console.log(`  ${fmt(e.rawSize).padStart(10)}  ${e.name}`);
    }
  }
}

// ── config audit (what is actually set in this repo) ────────────────────────
function auditConfig() {
  const out = [];
  let app = {};
  try { app = JSON.parse(fs.readFileSync(path.join(REPO, 'app.json'), 'utf8')); } catch { /* reported below */ }
  const expo = app.expo || {};
  const plugins = Array.isArray(expo.plugins) ? expo.plugins : [];
  const bp = plugins.find((p) => Array.isArray(p) && p[0] === 'expo-build-properties');
  const android = (bp && bp[1] && bp[1].android) || {};
  const add = (setting, value, note) => out.push({ setting, value: String(value), note });

  add('app.json expo.android.versionCode', expo.android ? expo.android.versionCode : '—', '');
  add('build-properties android.buildArchs', JSON.stringify(android.buildArchs || null),
    'arm64-v8a only ⇒ the 32-bit and x86 native slices are not built at all');
  add('build-properties android.enableBundleCompression', android.enableBundleCompression === true,
    'compresses JS/assets inside the AAB');
  add('build-properties android.packagingOptions.jniLibs.useLegacyPackaging',
    android.packagingOptions && android.packagingOptions.jniLibs ? android.packagingOptions.jniLibs.useLegacyPackaging : '—',
    'true = native libs compressed in the archive (smaller download, extracted at install)');
  add('build-properties android.enableMinifyInReleaseBuilds', android.enableMinifyInReleaseBuilds === true, 'R8 shrink + obfuscate');
  add('build-properties android.enableShrinkResourcesInReleaseBuilds', android.enableShrinkResourcesInReleaseBuilds === true, 'drops unused res/');
  add('build-properties android.enablePngCrunchInReleaseBuilds', android.enablePngCrunchInReleaseBuilds === true, 're-compresses PNGs');
  add('plugins/withArm64Only', plugins.some((p) => p === './plugins/withArm64Only'), 'injects ndk.abiFilters for direct APK builds');
  add('plugins onnxruntime-react-native', plugins.some((p) => p === 'onnxruntime-react-native'),
    'needed for the opt-in AI re-rank; its .so files are per-ABI, so arm64-only trims them');

  const assets = ['assets/catalogue.db.gz', 'assets/embeddings/model.onnx'];
  for (const a of assets) {
    try {
      const st = fs.statSync(path.join(REPO, a));
      add(a, fmt(st.size), st.size < 4096 ? 'PLACEHOLDER in the source ZIP — the real file is added at build time' : 'measured on disk');
    } catch { add(a, 'absent', 'not in the source ZIP'); }
  }
  return out;
}

function main() {
  const args = process.argv.slice(2);
  const verbose = args.includes('--verbose');
  const files = args.filter((a) => !a.startsWith('-'));
  let exit = 0;

  if (files.length) {
    for (const f of files) {
      try {
        const r = auditArtefact(f);
        printArtefactReport(r, { verbose });
        if (!/\.(apk|aab|zip)$/i.test(f)) console.log('\n(note: the file did not have an .apk/.aab extension, but it parsed as a zip)');
      } catch (e) {
        console.error(`could not read ${f}: ${e.message}`);
        exit = 1;
      }
    }
  } else {
    console.log('No artefact given — showing the CONFIG audit only.');
    console.log('For the real byte breakdown run: node tools/apk-size-audit.cjs /path/to/app.apk --verbose');
  }

  console.log('\n=== CONFIG (read from this repo) ===');
  for (const row of auditConfig()) {
    console.log(`  ${row.setting.padEnd(58)} ${String(row.value).padEnd(16)} ${row.note}`);
  }
  console.log('\nReminder: this tool prints only measured bytes. It never estimates a size.');
  process.exit(exit);
}

main();
