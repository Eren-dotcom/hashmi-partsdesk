// ── Maruti Suzuki staged-import generator ──────────────────────────────────
// Sources (legal, robots-respecting, no circumvention):
//   1. Maruti Suzuki Genuine Parts (MSGP) public sitemap — robots.txt allows
//      crawling and publishes msgp-sitemap.xml. ONE sitemap download only;
//      no product-page scraping. Yields OEM + part name (from URL slug) +
//      source URL. Prices/fitment are NOT in the sitemap -> null (unknown).
//   2. The app's own bundled seed reference rows (src/seedcatalog.ts) that
//      already carry Maruti fitment — enriched/validated, nothing invented.
// Output: data/maruti-staged-import.json (idempotent deterministic ids).
// Run: node tests/gen-maruti-staged.cjs   (needs network once for source 1,
//      or a previously saved sitemap at /tmp/msgp-sitemap.txt)
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const https = require('https');
const { execSync } = require('child_process');

const root = path.join(__dirname, '..');
const buildDir = path.join(__dirname, '.build-maruti');
const outPath = path.join(root, 'data', 'maruti-staged-import.json');
const SITEMAP_URL = 'https://www.marutisuzuki.com/msgp-sitemap.xml';
const CACHE = '/tmp/msgp-sitemap.txt';

function fetchText(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'HashmiCatalogResearch/1.0' } }, (res) => {
      if (res.statusCode !== 200) { reject(new Error(`HTTP ${res.statusCode}`)); res.resume(); return; }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve(buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf).toString('utf8') : buf.toString('utf8'));
      });
    });
    req.on('error', reject);
    req.setTimeout(60000, () => req.destroy(new Error('timeout')));
  });
}

const COLUMNS = ['id', 'name', 'brand', 'category', 'type', 'position', 'oem', 'partNumber', 'price', 'mrp', 'imageUrl', 'fitMake', 'fitModels', 'yearFrom', 'yearTo', 'fuel', 'hindiAliases', 'synonymAliases', 'source', 'sourceUrl'];
const OEM_RE = /^[0-9]{5}[A-Z][0-9A-Z]{3,5}$/;
const POS_DECODE = { lh: 'left', rh: 'right', fr: 'front', rr: 'rear', left: 'left', right: 'right', front: 'front', rear: 'rear' };

function titleWords(slug) {
  return slug.split('-').filter(Boolean).map((w) => (w.length <= 2 ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1))).join(' ').trim();
}

(async () => {
  fs.rmSync(buildDir, { recursive: true, force: true });
  execSync(
    `npx tsc src/semantic.ts src/seedcatalog.ts --ignoreConfig --outDir "${buildDir}" --module commonjs --target es2020 --moduleResolution bundler --esModuleInterop --skipLibCheck`,
    { cwd: root, stdio: 'pipe' },
  );
  const semi = require(path.join(buildDir, 'semantic.js'));
  const seed = require(path.join(buildDir, 'seedcatalog.js'));

  let xml;
  if (fs.existsSync(CACHE)) {
    xml = fs.readFileSync(CACHE, 'utf8');
    console.log('Using cached sitemap at', CACHE);
  } else {
    console.log('Downloading MSGP sitemap (single request)…');
    xml = await fetchText(SITEMAP_URL);
    try { fs.writeFileSync(CACHE, xml); } catch { /* cache best-effort */ }
  }
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  const partUrls = locs.filter((u) => u.includes('/genuine-parts/'));

  const counts = {
    sitemapLocs: locs.length,
    genuinePartsUrls: partUrls.length,
    msgpCandidates: 0,
    msgpRejectedNoName: 0,
    msgpRejectedBadOem: 0,
    msgpDupesRemoved: 0,
    msgpKept: 0,
    seedTotal: 0,
    seedMarutiKept: 0,
    seedRejected: 0,
    totalRows: 0,
  };

  const byOem = new Map();
  for (const url of partUrls) {
    const rest = url.split('/genuine-parts/')[1] || '';
    const segs = rest.split('/').filter(Boolean);
    if (segs.length < 2) { counts.msgpRejectedNoName++; continue; }
    const oemSeg = segs[segs.length - 1];
    if (!/[0-9]/.test(oemSeg) || oemSeg.length < 7) { counts.msgpRejectedNoName++; continue; }
    counts.msgpCandidates++;
    const baseOem = oemSeg.split('-')[0].toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!OEM_RE.test(baseOem)) { counts.msgpRejectedBadOem++; continue; }
    const slug = segs.slice(0, -1).join('-');
    const name = titleWords(slug);
    if (!name || !/[A-Za-z]/.test(name)) { counts.msgpRejectedNoName++; continue; }
    const tokens = semi.tokenizeText(slug.replace(/-/g, ' '));
    let type = null;
    const phrase = tokens.join(' ');
    type = semi.synonymCanonical(phrase);
    if (!type) {
      for (let i = 0; i < tokens.length && !type; i++) {
        for (let j = tokens.length; j > i && !type; j--) {
          type = semi.synonymCanonical(tokens.slice(i, j).join(' '));
        }
      }
    }
    let position = null;
    for (const t of tokens) { if (POS_DECODE[t]) { position = POS_DECODE[t]; break; } }
    const synonyms = type ? semi.synonymMembers(type).filter((m) => m !== type) : [];
    const row = {
      id: `msgp-${baseOem}`,
      name,
      brand: 'Maruti Suzuki',
      category: type,
      type,
      position,
      oem: baseOem,
      partNumber: null, // sitemap publishes no separate part number
      price: null,      // MSGP site prices are MRP (terms §5b) — never a selling rate; not harvested
      mrp: null,
      imageUrl: null,   // icon fallback in app
      fitMake: 'Maruti Suzuki',
      fitModels: '',    // per-model fitment is on product pages (not harvested in bulk)
      yearFrom: null,
      yearTo: null,
      fuel: null,
      hindiAliases: '',
      synonymAliases: synonyms.slice(0, 8).join(';'),
      source: 'MSGP sitemap',
      sourceUrl: url,
    };
    const prev = byOem.get(baseOem);
    if (prev) {
      counts.msgpDupesRemoved++;
      if (name.length > prev.name.length) byOem.set(baseOem, row); // keep richest record
      continue;
    }
    byOem.set(baseOem, row);
  }
  counts.msgpKept = byOem.size;
  const msgpRows = [...byOem.values()].sort((a, b) => a.oem.localeCompare(b.oem));

  // ── Existing bundled seed rows with Maruti fitment (enrich, never invent) ──
  const allSeed = seed.buildSeedCatalog();
  counts.seedTotal = allSeed.length;
  const seedRows = [];
  const seenSeed = new Set();
  for (const r of allSeed) {
    const models = String(r.fitment || '').split(',').map((s) => s.trim()).filter((s) => /^Maruti\s+/i.test(s));
    if (!models.length) continue;
    const [enName, hiName] = String(r.name || '').split(' · ');
    const name = (enName || '').trim();
    if (!name || !r.brand || !r.category) { counts.seedRejected++; continue; }
    const key = `${name.toLowerCase()}|${r.brand.toLowerCase()}|${models.join(';').toLowerCase()}`;
    if (seenSeed.has(key)) continue;
    seenSeed.add(key);
    const canon = semi.synonymCanonical(name.toLowerCase());
    seedRows.push({
      id: r.id,
      name,
      brand: r.brand,
      category: r.category,
      type: canon,
      position: null,
      oem: null,          // seed rows carry no OEM — do not fabricate
      partNumber: null,
      price: null,        // seed rows carry no price — MRP-as-rate leak guard (Bug 13)
      mrp: null,
      imageUrl: null,
      fitMake: 'Maruti Suzuki',
      fitModels: models.join(';'),
      yearFrom: null,
      yearTo: null,
      fuel: null,
      hindiAliases: (hiName || '').trim(),
      synonymAliases: canon ? semi.synonymMembers(canon).filter((m) => m !== canon).slice(0, 8).join(';') : '',
      source: 'bundled seed reference',
      sourceUrl: '',
    });
  }
  seedRows.sort((a, b) => a.id.localeCompare(b.id));
  counts.seedMarutiKept = seedRows.length;

  const rows = [...msgpRows, ...seedRows].map((r) => COLUMNS.map((c) => (r[c] === undefined ? null : r[c])));
  counts.totalRows = rows.length;

  const payload = {
    generatedAt: new Date().toISOString(),
    sources: [
      { name: 'Maruti Suzuki Genuine Parts — public sitemap index', url: SITEMAP_URL, basis: 'robots.txt allows crawling (Allow: /) and publishes this sitemap; single sitemap download, no product-page scraping, no login/captcha. MSGP terms §5b: site prices are MRP — prices not harvested and never used as selling rates.' },
      { name: 'Bundled seed reference catalog', url: 'src/seedcatalog.ts', basis: 'Pre-existing app data (generic names, no OEMs/prices by design); Maruti-fitment rows enriched into the same schema.' },
    ],
    counts,
    columns: COLUMNS,
    rows,
  };
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(payload));
  console.log(JSON.stringify(counts, null, 2));
  console.log('Wrote', outPath, fs.statSync(outPath).size, 'bytes');
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
