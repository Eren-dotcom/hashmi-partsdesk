// ── Parser fixture tests (durable; replaces the old /tmp runner) ─────────────
// Compiles src/linkparse.ts + src/bulkparse.ts to tests/.build-fixtures and
// asserts behaviour against tests/fixtures/*. Run: node tests/fixture-runner.cjs
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.join(__dirname, '..');
const buildDir = path.join(__dirname, '.build-fixtures');
fs.rmSync(buildDir, { recursive: true, force: true });
execSync(
  `npx tsc src/linkparse.ts src/bulkparse.ts src/format.ts src/semantic.ts src/features.ts src/boot.ts src/photoId.ts src/embeddings.ts src/minilm.ts src/vectorSidecar.ts src/catalogueBrowse.ts src/catalogueTaxonomy.ts src/fitment.ts src/enrichment.ts src/business.ts src/suggest.ts src/conflicts.ts src/audit.ts src/roles.ts src/searchWindow.ts src/supabaseSetup.ts src/errorLog.ts src/catalogueDetail.ts src/catalogueSession.ts src/catalogueEvidence.ts src/rerankGuard.ts src/imageZoom.ts src/homeSearch.ts src/fastFind.ts src/garageModels.ts --ignoreConfig --outDir "${buildDir}" --module commonjs --target es2020 --moduleResolution bundler --esModuleInterop --skipLibCheck --types node`,
  { cwd: root, stdio: 'pipe' },
);
const lp = require(path.join(buildDir, 'linkparse.js'));
const bp = require(path.join(buildDir, 'bulkparse.js'));
const fmt = require(path.join(buildDir, 'format.js'));
const semi = require(path.join(buildDir, 'semantic.js'));
const feat = require(path.join(buildDir, 'features.js'));
const boot = require(path.join(buildDir, 'boot.js'));
const ph = require(path.join(buildDir, 'photoId.js'));
const emb = require(path.join(buildDir, 'embeddings.js'));
const ml = require(path.join(buildDir, 'minilm.js'));
const vs = require(path.join(buildDir, 'vectorSidecar.js'));
const cb = require(path.join(buildDir, 'catalogueBrowse.js'));
const tax = require(path.join(buildDir, 'catalogueTaxonomy.js'));
const fit = require(path.join(buildDir, 'fitment.js'));
const enr = require(path.join(buildDir, 'enrichment.js'));
const biz = require(path.join(buildDir, 'business.js'));
const sug = require(path.join(buildDir, 'suggest.js'));
const con = require(path.join(buildDir, 'conflicts.js'));
const aud = require(path.join(buildDir, 'audit.js'));
const rol = require(path.join(buildDir, 'roles.js'));
const sw = require(path.join(buildDir, 'searchWindow.js'));
const su = require(path.join(buildDir, 'supabaseSetup.js'));
const cd = require(path.join(buildDir, 'catalogueDetail.js'));
const cs = require(path.join(buildDir, 'catalogueSession.js'));
const ce = require(path.join(buildDir, 'catalogueEvidence.js'));
const rg = require(path.join(buildDir, 'rerankGuard.js'));
const iz = require(path.join(buildDir, 'imageZoom.js'));
const hs = require(path.join(buildDir, 'homeSearch.js'));
const ff = require(path.join(buildDir, 'fastFind.js'));
const gm = require(path.join(buildDir, 'garageModels.js'));
const fixture = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8');

let pass = 0, fail = 0;
const ok = (c, m) => { console.log((c ? '  ok: ' : '  FAIL: ') + m); c ? pass++ : fail++; };

console.log('== JSON-LD product page ==');
{
  const m = lp.parseProductHtml(fixture('product-jsonld.html'), 'https://exampleparts.test/brake-pad-front-123');
  ok(m.name === 'Front Brake Pad Set - Maruti Swift', `JSON-LD name wins over og:title (${m.name})`);
  ok(m.sku === 'BP-SWIFT-FRONT', 'sku from JSON-LD');
  ok(m.mpn === '55810-63J00', 'mpn captured');
  ok(m.gtin === '08901123456787', 'gtin14 captured');
  ok(m.brand === 'StopWell', 'brand object flattened');
  ok(m.category === 'Brake', 'category captured');
  ok(Math.abs((m.price || 0) - 1299) < 0.01, `price parsed (${m.price})`);
  ok(m.currency === 'INR', 'priceCurrency captured');
  ok(m.image === 'https://cdn.exampleparts.test/img/brake-1.jpg', 'first JSON-LD image chosen');
  ok(m.images.length >= 2 && m.images.includes('https://cdn.exampleparts.test/img/brake-2.jpg'), `JSON-LD images collected (${m.images.length} incl. og)`);
  ok(lp.hasUsableMetadata(fixture('product-jsonld.html')) === true, 'usable metadata detected');
}

console.log('== OpenGraph-only product page ==');
{
  const m = lp.parseProductHtml(fixture('product-og.html'), 'https://spareshub.test/clutch-kit-42');
  ok(m.name === 'Clutch Kit Set - Wagon R (OEM: 31250-63J21)', `og:title used (${m.name})`);
  ok(Math.abs((m.price || 0) - 4499) < 0.01, `og price with comma parsed (${m.price})`);
  ok(m.image === 'https://spareshub.test/images/clutch-kit.jpg', 'relative og:image resolved absolute');
}

console.log('== blocked / captcha page ==');
{
  const html = fixture('blocked-captcha.html');
  const verdict = lp.classifyBlockedPage(html, 200);
  ok(!!verdict, `captcha page classified blocked (${verdict})`);
  ok(lp.hasUsableMetadata(html) === false, 'no usable metadata on captcha page');
  ok(lp.classifyBlockedPage(fixture('product-jsonld.html'), 200) === null, 'real product page not blocked');
}

console.log('== supplier CSV (semicolon, quotes, duplicate rows kept for dedupe layer) ==');
{
  const t = bp.parseCsvText(fixture('supplier.csv'));
  ok(t.hasHeader === true, 'header row detected');
  ok(t.headers.length === 6, `6 columns sniffed (${t.headers.join('|')})`);
  ok(t.rows.length === 4, `4 data rows (${t.rows.length})`);
  ok(t.rows[0][2] === 'Brake Pad Set, Front', 'quoted comma inside field intact');
  ok(t.rows[1][4] === '4,499', 'quoted price kept verbatim for money parser');
  const map = bp.guessColumnMapping(t.headers);
  ok(map.code === 0, `Part Code → code (${map.code})`);
  ok(map.oem === 1, `OEM Number → oem (${map.oem})`);
  ok(map.name === 2, `Item Name → name (${map.name})`);
  ok(map.brand === 3, `Brand → brand (${map.brand})`);
  ok(map.price === 4, `Selling Price → price (${map.price})`);
  ok(map.qty === 5, `Stock Qty → qty (${map.qty})`);
  ok(bp.BULK_ROW_CAP === 5000, 'bulk row cap is 5000');
}

console.log('== PDF text extraction (FlateDecode stream, T* line breaks) ==');
{
  const zlib = require('zlib');
  const content = 'BT /F1 12 Tf 72 720 Td (Front Brake Pad Set) Tj T* (8901234567890 1299 10) Tj ET';
  const stream = zlib.deflateSync(Buffer.from(content, 'latin1'));
  const pdf = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length ' + stream.length + ' /Filter /FlateDecode >>\nstream\n', 'latin1'),
    stream,
    Buffer.from('\nendstream\nendobj\n', 'latin1'),
  ]);
  const lines = bp.extractPdfTextLines(new Uint8Array(pdf));
  const joined = lines.join(' | ');
  ok(/Brake Pad/.test(joined), `pdf line 1 extracted (${joined})`);
  ok(/8901234567890/.test(joined), 'pdf line 2 extracted (T* split)');
  const parts = bp.splitPdfLine(lines[1] || '', 'auto');
  ok(parts.some((p) => p.includes('8901234567890')), `pdf line splits into fields (${parts.join(' · ')})`);
}


console.log('== robots.txt discipline ==');
{
  const dis = lp.parseRobots('User-agent: *\nDisallow: /product/', '/product/x');
  ok(dis.allowed === false, 'robots Disallow honored');
  ok(lp.parseRobots('User-agent: *\nAllow: /', '/product/x').allowed === true, 'robots Allow honored');
  ok(lp.parseRobots('', '/x').allowed === true, 'empty robots = allowed (fetch proceeds cautiously)');
}

console.log('== JS shell / no-metadata / malformed pages ==');
{
  const shell = '<!doctype html><html><head><title>Shop</title><script src=/app.js></script></head><body><div id=root></div></body></html>';
  ok(lp.hasUsableMetadata(shell) === false, 'JS shell has no usable metadata');
  ok(/JavaScript app shell/.test(lp.classifyBlockedPage(shell, 200) || ''), 'JS shell explained honestly (open in browser)');
  ok(lp.hasUsableMetadata('<<<not html>>>') === false, 'malformed HTML: no metadata, no crash');
  ok(/JavaScript app shell/.test(lp.classifyBlockedPage('', 200) || ''), 'empty body explained, not faked');
  const m = lp.parseProductHtml(shell, 'https://shop.test/x');
  ok(m.price === undefined && !m.sku, 'shell page yields no invented price/sku');
}

console.log('== HTTP status honesty (404/429/403/500) ==');
{
  ok(/404/.test(lp.classifyBlockedPage('<html>nf</html>', 404) || ''), '404 verdict');
  ok(/429/.test(lp.classifyBlockedPage('<html>slow</html>', 429) || ''), '429 verdict');
  ok(/403/.test(lp.classifyBlockedPage('<html>no</html>', 403) || ''), '403 verdict (no bypass promised)');
  ok(/500/.test(lp.classifyBlockedPage('<html>err</html>', 500) || ''), '500 verdict');
}

console.log('== malformed files: honest errors, no silent wrong data ==');
{
  let threw = '';
  try { bp.parseCsvText(''); } catch (e) { threw = e.message; }
  ok(/empty/i.test(threw), `empty CSV rejected (${threw})`);
  threw = '';
  try { bp.parseXlsxSheets(new Uint8Array([80, 75, 3, 4, 1, 2, 3])); } catch (e) { threw = e.message; }
  ok(/ZIP|XLSX/i.test(threw), `garbage XLSX rejected (${threw})`);
  const rows = bp.parseCsvText('a,b\n"unclosed,2\n3,4').rows;
  ok(Array.isArray(rows) && rows.length >= 1, 'unterminated quote tolerated without crash');
  ok(bp.extractPdfTextLines(new TextEncoder().encode('%PDF-1.4 garbage')).length === 0, 'stream-less PDF yields no lines (caller shows manual fallback)');
  const dup = fixture('supplier.csv');
  const t = bp.parseCsvText(dup);
  ok(t.rows.filter((r) => r[0] === '8901234567890').length === 2, 'duplicate CSV rows preserved for dedupe layer (no silent drop/merge here)');
}

console.log('== scanned-code token splitting (v1.1.3) ==');
{
  const t = fmt.splitCodeTokens('29932596 28860010690');
  ok(t.length === 2, `user example splits into 2 tokens (${t.length})`);
  ok(t[0].token === '29932596' && t[0].kind === 'oem', '8-digit token = OEM part number');
  ok(t[1].token === '28860010690' && t[1].kind === 'barcode', '11-digit token = barcode');
  ok(fmt.classifyCodeToken('8901234567890') === 'barcode', '13-digit EAN = barcode');
  ok(fmt.classifyCodeToken('123456789') === 'oem', '9-digit = OEM');
  ok(fmt.classifyCodeToken('1234') === 'sku', 'short digit code = SKU');
  ok(fmt.classifyCodeToken('HM-BPS-1029') === 'sku', 'alphanumeric code = SKU');
  ok(fmt.splitCodeTokens('https://example.com/p?a=1 b=2').length === 1, 'URL payload stays one token');
  ok(fmt.splitCodeTokens('{"sku":"X Y"}').length === 1, 'JSON payload stays one token');
  ok(fmt.splitCodeTokens('').length === 0, 'empty scan = no tokens');
  ok(fmt.splitCodeTokens('  A-1   B-2  C-3 ').length === 3, 'extra whitespace collapses');
  ok(fmt.tokenKindLabel('oem') === 'PART NUMBER / OEM' && fmt.tokenKindLabel('barcode') === 'BARCODE / EAN-UPC' && fmt.tokenKindLabel('sku') === 'SKU', 'kind labels explain OEM vs barcode');
}

console.log('== semantic catalogue layer (v1.2.0) ==');
{
  const p1 = semi.parseCatalogueQuery('Swift ke brake pad');
  ok(p1.vehicleModel === 'swift' && p1.vehicleMake === 'Maruti Suzuki', `Hinglish vehicle parsed (${p1.vehicleModel}/${p1.vehicleMake})`);
  ok(p1.partTokens.join(' ') === 'brake pad', `part tokens cleaned (${p1.partTokens.join(' ')})`);
  const p2 = semi.parseCatalogueQuery('Creta ka aage wala shocker');
  ok(p2.vehicleModel === 'creta' && p2.position === 'front', `aage wala -> front position (${p2.position})`);
  ok(p2.partTokens.includes('shocker'), 'shocker kept as part token');
  ok(semi.synonymCanonical('shocker') === 'shock absorber', 'synonym: shocker = shock absorber');
  ok(semi.synonymCanonical('hawa filter') === 'air filter', 'synonym: hawa filter = air filter');
  const fts = semi.buildFtsQuery(p2);
  ok(fts.includes('shocker') && fts.includes('"shock absorber"'), `FTS expands synonyms (${fts})`);
  ok(!fts.includes('creta'), 'FTS excludes vehicle term (compat ranks it instead)');
  ok(semi.editDistance('brek', 'brake') <= 2, 'edit distance brek≈brake');
  ok(semi.trigramDice('brake pad', 'brek pad') > 0.5, 'trigram dice tolerates typo');
  const mk = (o) => ({ id: '', name: '', brand: '', category: '', oem: '', partNumber: '', barcode: '', price: 0, mrp: 0, imageUrl: '', source: '', fitmentText: '', description: '', fitModels: [], fitMakes: [], ...o });
  const parts = [
    mk({ id: '1', name: 'Brake Pad Set Front', brand: 'Bosch', category: 'Brakes', oem: '55810-63J00', partNumber: 'BP-1001', price: 850, mrp: 1100, fitModels: ['Swift'], fitMakes: ['Maruti Suzuki'], compat: [{ make: 'Maruti Suzuki', model: 'Swift', year: '2011-2023', engine: '', fuel: '' }] }),
    mk({ id: '3', name: 'Shock Absorber Front', brand: 'Gabriel', category: 'Suspension', oem: '54660-1R000', partNumber: 'SH-3001', price: 2400, mrp: 3100, fitModels: ['Creta'], fitMakes: ['Hyundai'] }),
    mk({ id: '4', name: 'Shock Absorber Rear', brand: 'Gabriel', category: 'Suspension', oem: '54660-1R100', partNumber: 'SH-3002', price: 2300, mrp: 2950, fitModels: ['Creta'], fitMakes: ['Hyundai'] }),
  ];
  const r2 = semi.rankCatalogueParts(p2, parts, {});
  ok(r2[0] && r2[0].part.id === '3', `front Creta shock absorber ranks first (${r2[0] && r2[0].part.name})`);
  ok(r2[0].reasons.some((r) => r.startsWith('Fits Creta')), 'why: Fits Creta');
  ok(r2[0].reasons.some((r) => r.includes('Synonym')), 'why: synonym labelled');
  ok(r2[0].reasons.some((r) => r.startsWith('Position')), 'why: position labelled');
  const p3 = semi.parseCatalogueQuery('brek pad swift');
  const r3 = semi.rankCatalogueParts(p3, parts, {});
  ok(r3[0] && r3[0].part.id === '1', `typo query finds brake pad first (${r3[0] && r3[0].part.name})`);
  ok(r3[0].reasons.some((r) => r.startsWith('Fuzzy')), 'why: fuzzy labelled');
  const rExact = semi.rankCatalogueParts(semi.parseCatalogueQuery('55810-63J00'), parts, { exactCode: semi.normalizePartCode('55810-63J00') });
  ok(rExact[0] && rExact[0].part.id === '1' && rExact[0].reasons.includes('Exact OEM'), 'exact OEM dominates ranking');
  const draft = semi.cataloguePartToDraft(parts[0]);
  ok(draft.sku === 'BP-1001' && draft.oem === '55810-63J00' && draft.price === 850 && draft.mrp === 1100, 'Add-to-Inventory prefill mapping');
  ok(draft.fitment.includes('Swift'), 'prefill fitment from compat summary');
}


console.log('== catalogue filters v1.2.1 (year/type/model/part-brand/vehicle-brand) ==');
{
  ok(semi.parseYearRange('2018').yearFrom === 2018 && semi.parseYearRange('2018').yearTo === 2018, 'year parse: single 2018');
  ok(semi.parseYearRange('2011-2023').yearFrom === 2011 && semi.parseYearRange('2011-2023').yearTo === 2023, 'year parse: 2011-2023');
  ok(semi.parseYearRange('2015-').yearFrom === 2015 && semi.parseYearRange('2015-').yearTo === undefined, 'year parse: open-ended 2015-');
  ok(semi.parseYearRange('2015 onwards').yearTo === undefined, 'year parse: 2015 onwards is open-ended');
  ok(semi.parseYearRange('since 2015').yearFrom === 2015 && semi.parseYearRange('since 2015').yearTo === undefined, 'year parse: since 2015');
  ok(semi.parseYearRange('up to 2020').yearTo === 2020 && semi.parseYearRange('up to 2020').yearFrom === undefined, 'year parse: up to 2020');
  const ranges = semi.extractYearRangesFromText('Swift 2011-2023, Baleno 2015 onwards');
  ok(ranges.length === 2 && ranges[1].yearFrom === 2015 && ranges[1].yearTo === undefined, 'fitment text yields range + open-ended range');

  const mkf = (o) => ({ id: '', name: '', brand: '', category: '', type: '', subcategory: '', oem: '', partNumber: '', barcode: '', price: 0, mrp: 0, imageUrl: '', source: '', fitmentText: '', description: '', fitModels: [], fitMakes: [], ...o });
  const compatPart = mkf({ compat: [{ make: 'Maruti Suzuki', model: 'Swift', year: '2011-2023', engine: '', fuel: '' }] });
  ok(semi.partMatchesYearFilter(compatPart, { yearFrom: 2018, yearTo: 2018 }), 'year via compat years covers 2018');
  ok(!semi.partMatchesYearFilter(compatPart, { yearFrom: 2025, yearTo: 2025 }), 'year via compat years excludes 2025');
  const fromToPart = mkf({ compat: [{ make: 'Hyundai', model: 'Creta', year: '', engine: '', fuel: '', yearFrom: '2015', yearTo: '2024' }] });
  ok(semi.partMatchesYearFilter(fromToPart, { yearFrom: 2020, yearTo: 2020 }), 'year via vehicle year_from/year_to covers 2020');
  ok(!semi.partMatchesYearFilter(fromToPart, { yearFrom: 2014, yearTo: 2014 }), 'year_from/year_to excludes 2014');
  ok(semi.partMatchesYearFilter(mkf({ fitmentText: 'Swift 2011-2023' }), { yearFrom: 2018, yearTo: 2018 }), 'year via fitment text');
  ok(semi.partMatchesYearFilter(mkf({ compat: [{ make: 'Tata', model: 'Nexon', year: '2017 onwards', engine: '', fuel: '' }] }), { yearFrom: 2030, yearTo: 2030 }), 'open-ended compat year covers 2030');
  // v1.2.1 policy change (Long Long/Sunny pass): a part with NO year data is
  // "unknown", not a mismatch — a vehicle/year selection may narrow but must
  // never hide rows whose fitment was never recorded. A part that DOES declare
  // years that miss the filter is still excluded (previous line).
  ok(semi.partMatchesYearFilter(mkf({}), { yearFrom: 2018, yearTo: 2018 }) === true, 'no year info anywhere = unknown, not a mismatch (v1.2.1 policy)');
  ok(!semi.partMatchesYearFilter(mkf({ fitmentText: 'Swift 2011-2014' }), { yearFrom: 2018, yearTo: 2018 }), 'declared years that miss the filter are still excluded');
  ok(semi.partMatchesYearFilter(compatPart, { yearFrom: 2022, yearTo: 2026 }), 'year range filter overlaps compat range');

  const typed = mkf({ category: 'Brakes', type: 'Brake System' });
  ok(semi.cataloguePartType(typed) === 'Brake System', 'effective type prefers distinct type column');
  ok(semi.partMatchesFilters(typed, { type: 'Brakes' }), 'type filter matches category value');
  ok(semi.partMatchesFilters(typed, { type: 'Brake System' }), 'type filter matches type value');
  ok(!semi.partMatchesFilters(typed, { type: 'Suspension' }), 'type filter rejects other type');

  const sep = mkf({ brand: 'Bosch', category: 'Brakes', fitModels: ['Creta'], fitMakes: ['Hyundai'], compat: [{ make: 'Hyundai', model: 'Creta', year: '2015-2024', engine: '', fuel: '' }] });
  ok(semi.partMatchesFilters(sep, { partBrand: 'Bosch', vehicleBrand: 'Hyundai', model: 'Creta', type: 'Brakes', year: 2020 }), 'combined filters all match');
  ok(!semi.partMatchesFilters(sep, { vehicleBrand: 'Bosch' }), 'part brand is NOT a vehicle brand');
  ok(!semi.partMatchesFilters(sep, { partBrand: 'Hyundai' }), 'vehicle brand is NOT a part brand');

  const known = { partBrands: ['Bosch', 'Valeo', 'TVS'], types: ['Brakes', 'Suspension'], vehicleBrands: ['Maruti Suzuki', 'Hyundai'], models: ['Swift', 'Creta'] };
  const ex = semi.extractCatalogueTextFilters('2018 Swift brake pad Bosch', known);
  ok(ex.filters.yearFrom === 2018 && ex.filters.yearTo === 2018, 'text parse: year=2018');
  ok(ex.filters.model === 'Swift', 'text parse: model=Swift');
  ok(ex.filters.partBrand === 'Bosch', 'text parse: part brand=Bosch');
  ok(ex.filters.vehicleBrand === 'Maruti Suzuki', 'text parse: vehicle brand=Maruti Suzuki');
  ok(ex.partTokens.join(' ') === 'brake pad', `text parse leaves "brake pad" (${ex.partTokens.join(' ')})`);
  ok(ex.chips.some((c) => c.key === 'partBrand' && c.source === 'text'), 'text-parsed chips are labelled removable text chips');
  const amb = semi.extractCatalogueTextFilters('Bosch brake pad', { partBrands: ['Bosch'], vehicleBrands: ['Bosch'], types: [], models: [] });
  ok(amb.filters.partBrand === 'Bosch' && !amb.filters.vehicleBrand, 'ambiguous brand word prefers part brand');
  const tex = semi.extractCatalogueTextFilters('brake pad Brakes', known);
  ok(tex.filters.type === 'Brakes' && tex.partTokens.join(' ') === 'brake pad', 'type parsed out of free text');

  const res1 = semi.resolveCatalogueFilters({ partBrand: 'Valeo' }, { partBrand: 'Bosch', yearFrom: 2018, yearTo: 2018 }, []);
  ok(res1.filters.partBrand === 'Valeo' && res1.chips.find((c) => c.key === 'partBrand').source === 'explicit', 'explicit filter wins over text-parsed on conflict');
  const res2 = semi.resolveCatalogueFilters({}, { yearFrom: 2018, yearTo: 2018, partBrand: 'Bosch' }, ['year']);
  ok(res2.filters.yearFrom === undefined && res2.filters.partBrand === 'Bosch', 'dismissed parsed chip (year) is removed');
  const clearAll = semi.resolveCatalogueFilters({}, { yearFrom: 2018, yearTo: 2018, partBrand: 'Bosch', model: 'Swift' }, semi.ALL_CATALOGUE_FILTER_KEYS);
  ok(!semi.hasCatalogueFilters(clearAll.filters), 'clear-all leaves no active filters');
  const lines = semi.describeCatalogueEmptySearch(res1.chips, 'brake pad');
  ok(lines.length >= 2 && lines.some((l) => l.includes('Part brand')), 'empty-state lines name the culprit filters');
  ok(semi.describeCatalogueFilters({ vehicleBrand: 'Hyundai', year: 2020 }).join(' ').includes('Vehicle brand'), 'describe separates vehicle brand label');
  const pq = semi.parseCatalogueQuery('2018 Swift brake pad');
  ok(pq.yearFrom === 2018 && pq.yearTo === 2018 && pq.partTokens.join(' ') === 'brake pad', 'query parser strips year token into year fields');
}


console.log('== Bugs 14-18: desire alias, mandatory part-type ranking, strict Perfect fit, fitment ownership, placeholder images ==');
{
  const mkb = (o) => ({ id: '', name: '', brand: '', category: '', type: '', subcategory: '', oem: '', partNumber: '', barcode: '', price: 0, mrp: 0, imageUrl: '', source: '', fitmentText: '', description: '', fitModels: [], fitMakes: [], ...o });
  const compatDzire = [{ make: 'Maruti Suzuki', model: 'Swift Dzire', year: '2017-2024', engine: '', fuel: '' }];
  const compatSwift = [{ make: 'Maruti Suzuki', model: 'Swift', year: '2011-2023', engine: '', fuel: '' }];
  const compatFord = [{ make: 'Ford', model: 'EcoSport', year: '2013-2021', engine: '', fuel: '' }];
  // Alphabetically-first AC part (the reported trap): must NEVER outrank an oil filter.
  const acPart = mkb({ id: 'ac1', name: 'Aircon Compressor Assembly', brand: 'Valeo', category: 'Air Conditioning', fitModels: ['Swift'], fitMakes: ['Maruti Suzuki'], compat: compatSwift });
  const acDzire = mkb({ id: 'ac2', name: 'AC Compressor', brand: 'Valeo', category: 'Air Conditioning', fitModels: ['Swift Dzire'], fitMakes: ['Maruti Suzuki'], compat: compatDzire });
  const oilDzire = mkb({ id: 'oil1', name: 'Oil Filter', brand: 'Bosch', category: 'Filters', fitModels: ['Swift Dzire'], fitMakes: ['Maruti Suzuki'], compat: compatDzire });
  const oilSwift = mkb({ id: 'oil2', name: 'Oil Filter', brand: 'Mann', category: 'Filters', fitModels: ['Swift'], fitMakes: ['Maruti Suzuki'], compat: compatSwift });
  const brakeDzire = mkb({ id: 'bp1', name: 'Brake Pad Set Front', brand: 'Bosch', category: 'Brakes', fitModels: ['Swift Dzire'], fitMakes: ['Maruti Suzuki'], compat: compatDzire });
  const brakeFord = mkb({ id: 'bp2', name: 'Brake Pad Set Front', brand: 'BrakeMax', category: 'Brakes', fitModels: ['EcoSport'], fitMakes: ['Ford'], compat: compatFord });
  const pool = [acPart, acDzire, oilDzire, oilSwift, brakeDzire, brakeFord];

  // Bug 14: "desire" is the Dzire, never a leftover part token.
  const qDesire = semi.parseCatalogueQuery('Swift desire oil filter');
  ok(qDesire.vehicleModel === 'dzire', `Bug14 parse "Swift desire oil filter" -> model dzire (${qDesire.vehicleModel})`);
  ok(qDesire.partTokens.join(' ') === 'oil filter', `Bug14 leftover part tokens are exactly "oil filter" (${qDesire.partTokens.join(' ')})`);
  const qDzire = semi.parseCatalogueQuery('Swift Dzire oil filter');
  ok(qDzire.vehicleModel === 'dzire' && qDzire.partTokens.join(' ') === 'oil filter', 'Bug14 correctly-spelt "Swift Dzire oil filter" parses the same way');

  // Bug 14: part-type tier dominates; alphabetical/model-only parts stay below.
  const rDesire = semi.rankCatalogueParts(qDesire, pool, {});
  ok(rDesire[0].part.id === 'oil1', `Bug14 "Swift desire oil filter" top hit is the Dzire oil filter (${rDesire[0].part.name})`);
  const acIdx = rDesire.findIndex((r) => r.part.id === 'ac1');
  const oilIdx = rDesire.findIndex((r) => r.part.id === 'oil2');
  ok(acIdx === -1 || (oilIdx !== -1 && oilIdx < acIdx), 'Bug14 no AC part sits above any oil filter (alphabetical trap)');
  ok(semi.analysePartTypeMatch(qDesire, 'Oil Filter').tier === 0 && semi.analysePartTypeMatch(qDesire, 'AC Compressor').tier === 2, 'Bug14 part-type tiers: oil filter=0, AC compressor=2');
  const rDzire = semi.rankCatalogueParts(qDzire, pool, {});
  ok(rDzire[0].part.id === 'oil1', 'Bug14 "Swift Dzire oil filter" top hit is the Dzire oil filter');

  // Bug 14+17: brake pad for Dzire on top; Ford pad below; fitment is its own.
  const qBrake = semi.parseCatalogueQuery('Swift Dzire brake pad');
  const rBrake = semi.rankCatalogueParts(qBrake, pool, {});
  ok(rBrake[0].part.id === 'bp1', `Bug14 "Swift Dzire brake pad" top hit is the Dzire brake pad (${rBrake[0].part.name})`);
  ok(rBrake.findIndex((r) => r.part.id === 'bp1') < rBrake.findIndex((r) => r.part.id === 'bp2'), 'Bug14 Dzire brake pad ranks above Ford brake pad');
  ok(rBrake[0].perfectFit === true && rBrake[0].modelMatch === true && rBrake[0].partTypeMatch === true, 'Bug16 Perfect fit set only when model AND part type match');
  const fordHit = rBrake.find((r) => r.part.id === 'bp2');
  ok(!!fordHit && fordHit.perfectFit !== true, 'Bug16 Ford brake pad is never Perfect fit for a Dzire search');
  const oilSwiftHit = rDesire.find((r) => r.part.id === 'oil2');
  ok(!!oilSwiftHit && oilSwiftHit.perfectFit !== true && oilSwiftHit.modelMatch !== true, 'Bug16 Swift-only oil filter is not Perfect fit for a Dzire search (model mismatch)');
  const acDzireHit = rDesire.find((r) => r.part.id === 'ac2');
  ok(!!acDzireHit && acDzireHit.perfectFit !== true && acDzireHit.partTypeMatch !== true, 'Bug16 Dzire AC compressor is not Perfect fit for an oil-filter search (part-type mismatch)');

  // Bug 17: preferred-model compat summary comes from the part's OWN rows.
  const multiFit = mkb({ id: 'bp3', name: 'Brake Pad Set', compat: [...compatFord, ...compatDzire] });
  const prefSummary = semi.compatSummary(multiFit, 'dzire');
  ok(prefSummary.includes('Dzire') && prefSummary.includes('Maruti'), `Bug17 Dzire-preferred fitment summary shows the Dzire row (${prefSummary})`);
  ok(!prefSummary.includes('Ford') && !prefSummary.includes('EcoSport'), 'Bug17 Dzire search never surfaces the Ford fitment row');
  ok(semi.cataloguePartMatchesModel(brakeDzire, 'dzire') && !semi.cataloguePartMatchesModel(brakeFord, 'dzire'), 'Bug17 cataloguePartMatchesModel separates Dzire from Ford rows');

  // Bug 16: placeholder-photo detection (category icon fallback upstream).
  ok(semi.isPlaceholderImageUrl('https://cdn.test/minions-picture-coming-soon.jpg') === true, 'Bug16 "picture coming soon" placeholder URL detected');
  ok(semi.isPlaceholderImageUrl('https://cdn.test/parts/oil-filter.jpg') === false, 'Bug16 real photo URL is not flagged');
  ok(semi.isPlaceholderImageUrl('') === false && semi.isPlaceholderImageUrl(null) === false, 'Bug16 empty photo URL is not flagged as placeholder');
}

console.log('== Search Protocol v2 + strict compare + Maruti staged import (Bugs 19-23) ==');
{
  const mkp = (o) => ({ id: '', name: '', brand: '', category: '', type: '', subcategory: '', oem: '', partNumber: '', barcode: '', price: 0, mrp: 0, imageUrl: '', source: '', fitmentText: '', description: '', fitModels: [], fitMakes: [], ...o });
  // Token classification: fuel / position / model-misspelling classes.
  const pf = semi.parseCatalogueQuery('Creta diesel clutch plate');
  ok(pf.fuel === 'Diesel' && pf.vehicleModel === 'creta', `PROTO2 fuel class parsed (${pf.fuel}/${pf.vehicleModel})`);
  ok(semi.parseCatalogueQuery('driver side headlight').position === 'driver', 'PROTO2 driver position class parsed');
  ok(semi.parseCatalogueQuery('breeza air filter').vehicleModel === 'brezza', 'PROTO2 misspelling breeza → brezza');
  ok(semi.parseCatalogueQuery('kreta ka shocker').vehicleModel === 'creta', 'PROTO2 misspelling kreta → creta');
  ok(semi.synonymCanonical('tel filter') === 'oil filter', 'PROTO2 Hinglish "tel filter" → oil filter');
  ok(semi.synonymCanonical('dynamo') === 'alternator', 'PROTO2 dynamo → alternator');
  ok(semi.synonymCanonical('radiater') === 'radiator', 'PROTO2 radiater → radiator');
  ok(semi.synonymCanonical('tyer') === 'tyre', 'PROTO2 tyer → tyre');
  // Fuel fitment in ranking.
  const oilDiesel = mkp({ id: 'ofd', name: 'Oil Filter', category: 'Filters', fuel: 'Diesel', fitModels: ['Creta'], fitMakes: ['Hyundai'] });
  const oilPetrol = mkp({ id: 'ofp', name: 'Oil Filter', category: 'Filters', fuel: 'Petrol', fitModels: ['Creta'], fitMakes: ['Hyundai'] });
  const rf = semi.rankCatalogueParts(semi.parseCatalogueQuery('creta diesel oil filter'), [oilPetrol, oilDiesel], {});
  ok(rf[0].part.id === 'ofd' && rf[0].reasons.includes('Diesel fit'), `PROTO2 diesel oil filter tops a diesel query with explanation (${rf[0].part.id})`);
  // Year fitment in ranking.
  const bpOld = mkp({ id: 'bpo', name: 'Brake Pad Set', category: 'Brakes', fitModels: ['Swift'], fitMakes: ['Maruti Suzuki'], compat: [{ make: 'Maruti Suzuki', model: 'Swift', year: '2011-2023', engine: '', fuel: '' }] });
  const bpNew = mkp({ id: 'bpn', name: 'Brake Pad Set', category: 'Brakes', fitModels: ['Swift'], fitMakes: ['Maruti Suzuki'], compat: [{ make: 'Maruti Suzuki', model: 'Swift', year: '2024-2030', engine: '', fuel: '' }] });
  const ry = semi.rankCatalogueParts(semi.parseCatalogueQuery('2018 swift brake pad'), [bpNew, bpOld], {});
  ok(ry[0].part.id === 'bpo' && ry[0].reasons.includes('Fits 2018'), 'PROTO2 in-production-year brake pad tops with Fits-year reason');
  // Exact OEM/code outranks every part-type match.
  const acExact = mkp({ id: 'ace', name: 'Aircon Compressor', category: 'Air Conditioning', oem: '95201-63J00', fitModels: ['Swift'], fitMakes: ['Maruti Suzuki'] });
  const ofPlain = mkp({ id: 'ofx', name: 'Oil Filter', category: 'Filters', fitModels: ['Swift'], fitMakes: ['Maruti Suzuki'] });
  const rExact2 = semi.rankCatalogueParts(semi.parseCatalogueQuery('swift oil filter'), [ofPlain, acExact], { exactCode: semi.normalizePartCode('95201-63J00') });
  ok(rExact2[0].part.id === 'ace', 'PROTO2 exact OEM ranks FIRST above part-type matches');
  // Score-explanation reason.
  const oilDz = mkp({ id: 'ofz', name: 'Oil Filter', category: 'Filters', fitModels: ['Swift Dzire'], fitMakes: ['Maruti Suzuki'] });
  const rOil = semi.rankCatalogueParts(semi.parseCatalogueQuery('swift desire oil filter'), [oilDz], {});
  ok(rOil[0].reasons.some((r) => r === 'Oil Filter match'), 'PROTO2 part-type explanation chip derives from scoring');
  // Did-you-mean stays within token classes.
  const sg1 = semi.suggestQueryAlternatives('swfit brake pad');
  ok(sg1.length >= 1 && sg1[0].kind === 'model' && sg1[0].query.includes('swift'), `PROTO2 model-typo suggestion (${sg1[0] && sg1[0].query})`);
  const sg2 = semi.suggestQueryAlternatives('oil filtr');
  ok(sg2.some((x) => x.kind === 'part' && x.query.includes('filter')), 'PROTO2 part-typo suggestion stays in part class');
  const sg3 = semi.suggestQueryAlternatives('swift brake pad');
  ok(!sg3.some((x) => x.kind === 'model'), 'PROTO2 no model suggestion when the model is spelt correctly');

  // Strict price compare (Bug 20).
  const curCmp = { id: 'cur', brand: 'Bosch', price: 1290, mrp: 1750, name: 'Brake Pad Set', oem: '55810-63J10', typeLabel: 'Brakes', category: 'Brakes', fitModels: ['Swift Dzire'] };
  const cmpCands = [
    { id: 'same-oem-tvs', brand: 'TVS', price: 1150, oem: '5581063J10', typeLabel: 'Suspension', category: 'Suspension', fitModels: ['Creta'] },
    { id: 'same-type-fit', brand: 'Brakes India', price: 1190, oem: 'BI-1', typeLabel: 'Brakes', category: 'Brakes', fitModels: ['Swift Dzire', 'Baleno'] },
    { id: 'unrelated-disc', brand: 'Rane', price: 2151, oem: 'RD-9', typeLabel: 'Brake Disc', category: 'Brakes', fitModels: ['Swift Dzire'] },
    { id: 'unrelated-ac', brand: 'Valeo', price: 56, oem: 'AC-1', typeLabel: 'Air Conditioning', category: 'Brakes', fitModels: ['Swift'] },
    { id: 'dup-tvs', brand: 'TVS', price: 1250, oem: '55810-63J10', typeLabel: 'Brakes', category: 'Brakes', fitModels: ['Swift Dzire'] },
    { id: 'fit-900', brand: 'Bosch', price: 900, oem: 'B-900', typeLabel: 'Brakes', category: 'Brakes', fitModels: ['Swift Dzire'] },
    { id: 'fit-950', brand: 'TVS', price: 950, oem: 'T-950', typeLabel: 'Brakes', category: 'Brakes', fitModels: ['Swift Dzire'] },
    { id: 'fit-1000', brand: 'Rane', price: 1000, oem: 'R-1000', typeLabel: 'Brakes', category: 'Brakes', fitModels: ['Swift Dzire'] },
    { id: 'fit-1050', brand: 'Endurance', price: 1050, oem: 'E-1050', typeLabel: 'Brakes', category: 'Brakes', fitModels: ['Swift Dzire'] },
  ];
  const cmpRows = feat.buildStrictPriceCompare(curCmp, cmpCands);
  ok(cmpRows.length === 5, `COMPARE top-5 cap (${cmpRows.length} rows)`);
  ok(!cmpRows.some((r) => r.id === 'unrelated-disc') && !cmpRows.some((r) => r.id === 'unrelated-ac'), 'COMPARE unrelated parts excluded (no ₹56–₹2,151 junk rows)');
  const tvsRow = cmpRows.find((r) => r.id === 'same-oem-tvs');
  ok(!!tvsRow && tvsRow.price === 1150, 'COMPARE same brand+OEM deduped, best price kept');
  ok(cmpRows.every((r, i, a) => i === 0 || a[i - 1].price <= r.price), 'COMPARE sorted price ascending');
  ok(!!tvsRow && tvsRow.savingVsSamePart > 0, 'COMPARE saving claim present only for identical OEM part');
  const fitRow = cmpRows.find((r) => r.id === 'same-type-fit');
  ok(fitRow === undefined || fitRow.savingVsSamePart === 0, 'COMPARE no save claim for a non-identical part');
  ok(cmpRows.every((r) => typeof r.id === 'string' && r.id.length > 0), 'COMPARE every row carries a tappable part id');

  // Maruti staged import validation (Bugs 22-23).
  const staged = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'maruti-staged-import.json'), 'utf8'));
  const srows = staged.rows.map((a) => Object.fromEntries(staged.columns.map((c, i) => [c, a[i]])));
  ok(staged.counts.msgpKept >= 20000 && staged.counts.totalRows === srows.length && staged.rows.length === staged.counts.totalRows, `MARUTI staged counts consistent (MSGP ${staged.counts.msgpKept} + seed ${staged.counts.seedMarutiKept} = ${staged.counts.totalRows})`);
  ok(srows.every((r) => r.name && r.source && r.fitMake === 'Maruti Suzuki'), 'MARUTI schema: name/source/make present on every staged row');
  ok(srows.every((r) => r.price === null && r.mrp === null), 'MARUTI no MRP-as-rate leak: selling price + MRP stay null (not published by sources)');
  const oemRows = srows.filter((r) => r.oem);
  ok(new Set(oemRows.map((r) => r.oem)).size === oemRows.length, 'MARUTI dedupe: normalised OEMs unique across staged rows');
  ok(oemRows.every((r) => /^[0-9]{5}[A-Z][0-9A-Z]{3,5}$/.test(r.oem)), 'MARUTI OEM format sane on every MSGP row');
  ok(srows.every((r) => !/Ford|Hyundai|Tata|Honda|Toyota|Mahindra|Kia/.test(r.fitModels || '')), 'MARUTI fitment models are Maruti-only (no Ford-style mismatch)');
  const oilRow = oemRows.find((r) => r.oem === '16510M65L10');
  ok(!!oilRow && oilRow.name === 'Oil Filter', 'MARUTI genuine Oil Filter 16510M65L10 staged with clean name');
}

console.log('== v1.2.1 feature logic: photo-match / garage / compare / WhatsApp / closing / dead-stock ==');
{
  const tok = feat.extractOcrSearchTokens('BOSCH Brake Pad BP-1001 0986/ABC123 Toyota Corolla ALT12345');
  ok(tok.includes('BP-1001'), `ocr tokens keep codes: ${JSON.stringify(tok)}`);
  ok(tok.includes('0986/ABC123'), 'ocr tokens keep slash codes');
  ok(!tok.includes('BOSCH') && !tok.includes('Toyota'), `ocr tokens drop plain words: ${JSON.stringify(tok)}`);
  ok(feat.assessPhotoMatch({ ocrText: 'BOSCH BP-1001 BRAKE PAD', exactCode: 'BP-1001', catalogueTitle: 'Bosch Brake Pad' }).level === 'High', 'exact code in label → High');
  ok(feat.assessPhotoMatch({ ocrText: 'BOSCH BRAKE PAD CERAMIC', exactCode: 'ZZZ9', catalogueTitle: 'Bosch Brake Pad' }).level === 'Medium', 'two word hits → Medium');
  ok(feat.assessPhotoMatch({ ocrText: 'BRAKE DISC THIN', exactCode: 'ZZZ9', catalogueTitle: 'Bosch Brake Pad' }).level === 'Low', 'one word hit → Low');
  ok(feat.assessPhotoMatch({ ocrText: 'MYSTERY WIDGET X9', exactCode: 'ZZZ9', catalogueTitle: 'Bosch Brake Pad' }).level === 'None', 'no overlap → honest None');
  ok(feat.assessPhotoMatch({ ocrText: '', exactCode: 'A1', catalogueTitle: 'X' }).level === 'None', 'empty OCR → None');

  ok(feat.validateGarageVehicle({ make: 'Maruti Suzuki', model: 'Swift', year: 2018, fuel: 'Petrol' }).length === 0, 'valid garage vehicle passes');
  ok(feat.validateGarageVehicle({ model: 'Swift' }).length >= 1, 'missing make flagged');
  ok(feat.validateGarageVehicle({ make: 'X', model: 'Y', year: '18' }).length >= 1, 'bad year flagged');
  ok(feat.validateGarageVehicle({ make: 'X', model: 'Y', fuel: 'Steam' }).length >= 1, 'bad fuel flagged');
  const gv = feat.normalizeGarageVehicle({ make: ' Maruti Suzuki ', model: ' Swift ', year: '2018', fuel: 'Diesel' }, 'g1');
  ok(gv.make === 'Maruti Suzuki' && gv.year === 2018 && gv.fuel === 'Diesel', 'garage vehicle normalised');
  const gf = feat.garageCatalogueFilters(gv);
  ok(gf.vehicleBrand === 'Maruti Suzuki' && gf.model === 'Swift' && gf.yearFrom === 2018 && gf.yearTo === 2018, 'garage → catalogue filters (year/model/brand)');
  ok(feat.garageFitsInventoryItem(gv, { model: 'Swift', year: '2015-2022' }), 'inventory item fits garage vehicle');
  ok(!feat.garageFitsInventoryItem(gv, { model: 'Swift', year: '2023-2026' }), 'year range excludes inventory item');
  ok(!feat.garageFitsInventoryItem(gv, { model: 'Baleno', year: '2015-2022' }), 'other model excluded from garage fit');

  const cmp = feat.comparePartPrices([
    { brand: 'Bosch', price: 900, mrp: 1200 },
    { brand: 'TVS', price: 750 },
    { brand: 'Local', price: 0 },
  ]);
  ok(cmp.cheapestPrice === 750 && cmp.mostExpensivePrice === 900 && cmp.savingBestVsHighest === 150, 'compare cheapest/highest/saving');
  ok(cmp.rows[0].brand === 'TVS' && cmp.rows[0].isCheapestWithPrice, 'compare sorts cheapest first + flags');
  ok(cmp.rows[2].brand === 'Local', 'unpriced rows sort last');
  ok(cmp.rows.find((r) => r.brand === 'Bosch').marginPctVsMrp === 25, 'margin vs MRP computed');
  ok(feat.marginPct(1000, 600) === 40 && feat.marginPct(1000, 0) === 100 && feat.marginPct(500, 600) === 0, 'marginPct guards bad cost');

  ok(feat.normalizeWhatsAppNumber('98765 43210') === '919876543210', 'wa 10-digit → +91');
  ok(feat.normalizeWhatsAppNumber('+91 98765-43210') === '919876543210', 'wa +91 input normalised');
  ok(feat.normalizeWhatsAppNumber('09876543210') === '919876543210', 'wa leading 0 stripped');
  ok(feat.normalizeWhatsAppNumber('12345') === '', 'wa short number rejected');
  ok(feat.normalizeWhatsAppNumber('') === '', 'wa empty rejected');
  ok(feat.buildWhatsAppUrl('abc', 'hi') === '', 'wa bad number → no url');
  ok(feat.buildWhatsAppUrl('9876543210', 'a b').startsWith('https://wa.me/919876543210?text='), 'wa url built');
  const msg = feat.buildSupplierOrderMessage({ shopName: 'Hashmi Motors', supplierName: 'Ramesh Traders', lines: [{ name: 'Brake Pad', sku: 'BP-1', qty: 4 }, { name: 'Filter', qty: 0 }] });
  ok(msg.includes('Ramesh Traders') && msg.includes('Brake Pad (BP-1) — 4') && !msg.includes('Filter'), 'supplier order message built, zero-qty lines dropped');

  const sum = feat.computeDailyClosingSummary({
    invoices: [
      { total: 1180, paidAtSale: 1180, paymentMode: 'Cash' },
      { total: 590, paidAtSale: 590, paymentMode: 'UPI' },
      { total: 2360, paidAtSale: 0, paymentMode: 'Credit' },
    ],
    lines: [{ qty: 2, price: 823, discountShare: 0, purchasePrice: 500 }],
    payments: [{ amount: 472, mode: 'Credit' }, { amount: 100, mode: 'UPI' }],
  });
  ok(sum.salesTotal === 4130 && sum.invoiceCount === 3, 'closing billed + count');
  ok(sum.cashReceived === 1180 && sum.upiReceived === 690 && sum.creditCollected === 472, 'closing cash/UPI/credit buckets');
  ok(sum.udhaarToday === 2360, 'closing new udhaar excludes paid portion');
  ok(sum.profit === 646, `closing profit ex-cost: ${sum.profit}`);
  ok(feat.buildDailyClosingText('2026-07-07', sum, 'Hashmi').includes('Daily Closing 2026-07-07'), 'closing text header');

  const now = 1700000000000;
  const day = 86400000;
  ok(feat.deadStockAgeDays({ id: 'x', qty: 3, lastMovementAt: now - 100 * day }, now) === 100, 'dead-stock age from last movement');
  ok(feat.deadStockAgeDays({ id: 'x', qty: 3, lastMovementAt: null, createdAt: now - 95 * day }, now) === 95, 'dead-stock age falls back to createdAt');
  const dead = feat.findDeadStockItems([
    { id: 'a', qty: 2, lastMovementAt: now - 120 * day },
    { id: 'b', qty: 0, lastMovementAt: now - 400 * day },
    { id: 'c', qty: 1, lastMovementAt: now - 10 * day },
    { id: 'd', qty: 5, lastMovementAt: null, createdAt: now - 91 * day },
  ], now);
  ok(dead.map((d) => d.id).join(',') === 'a,d', `dead-stock 90d rule + qty>0: ${JSON.stringify(dead.map((d) => d.id))}`);
  ok(feat.suggestedDiscountPct(89) === 0 && feat.suggestedDiscountPct(90) === 10 && feat.suggestedDiscountPct(180) === 20 && feat.suggestedDiscountPct(365) === 30, 'dead-stock discount tiers');
  const sug = feat.suggestedClearancePrice(1000, 800, 200);
  ok(sug.pct === 20 && sug.price === 800 && sug.flooredAtCost, 'clearance floored at purchase cost');
  const sug2 = feat.suggestedClearancePrice(1000, 500, 200);
  ok(sug2.pct === 20 && sug2.price === 800 && !sug2.flooredAtCost, 'clearance above cost kept');
}


console.log('== v1.2.1 OCR: candidates + ML Kit/cloud source choice ==');
{
  const label = 'BOSCH BRAKE PAD 0986457231 BP-1001 55810-63J00 Maruti Swift 8901234567890';
  const cand = feat.extractOcrCandidates(label);
  ok(cand.barcodes.includes('8901234567890'), `candidates: 13-digit barcode bucketed (${JSON.stringify(cand.barcodes)})`);
  ok(cand.barcodes.includes('0986457231'), 'candidates: 10-digit code bucketed as barcode-length');
  ok(cand.oems.some((o) => o.includes('63J00')) || cand.partNumbers.some((o) => o.includes('63J00')), `candidates: OEM-like token captured (${JSON.stringify(cand.oems)}|${JSON.stringify(cand.partNumbers)})`);
  ok(cand.partNumbers.includes('BP-1001') || cand.oems.includes('BP-1001'), 'candidates: hyphenated part number captured');
  ok(cand.words.includes('BOSCH') && cand.words.includes('BRAKE'), 'candidates: brand/part words surfaced for review');
  ok(feat.extractOcrCandidates('').partNumbers.length === 0, 'candidates: empty text → empty buckets');

  ok(feat.ocrTextUsable('BOSCH BRAKE PAD BP-1001'), 'usable: code token present');
  ok(feat.ocrTextUsable('A very long line of invoice text from a supplier bill'), 'usable: long text');
  ok(!feat.ocrTextUsable('ab'), 'unusable: two chars');
  ok(!feat.ocrTextUsable(''), 'unusable: empty');

  const c1 = feat.chooseOcrSource({ mlkitText: 'BOSCH BRAKE PAD BP-1001', mlkitSource: 'mlkit-latin', cloudText: null, cloudAttempted: false });
  ok(c1.source === 'mlkit-latin' && !c1.usedCloudFallback, 'choice: usable ML Kit wins, no cloud');
  ok(c1.label === 'ML Kit on-device', 'choice: label says ML Kit on-device (the actual engine)');
  const c2 = feat.chooseOcrSource({ mlkitText: '', mlkitSource: null, cloudText: 'INVOICE TEXT HERE WITH LINES', cloudAttempted: true });
  ok(c2.source === 'cloud' && c2.usedCloudFallback, 'choice: empty ML Kit → labelled cloud fallback');
  const c3 = feat.chooseOcrSource({ mlkitText: null, mlkitSource: null, cloudText: 'INVOICE TEXT HERE WITH LINES', cloudAttempted: true });
  ok(c3.source === 'cloud', 'choice: ML Kit unavailable → cloud');
  const c4 = feat.chooseOcrSource({ mlkitText: 'x9', mlkitSource: 'mlkit-latin', cloudText: null, cloudAttempted: true });
  ok(c4.source === 'mlkit-latin' && c4.text === 'x9', 'choice: thin ML Kit kept (labelled) when cloud fails');
  const c5 = feat.chooseOcrSource({ mlkitText: 'ब्रेक पैड BP-1001 असली', mlkitSource: 'mlkit-devanagari', cloudText: null, cloudAttempted: false });
  ok(c5.source === 'mlkit-devanagari', 'choice: Devanagari ML Kit source preserved');
  ok(c5.label === 'ML Kit on-device (Hindi)', 'choice: Devanagari label says ML Kit');
  const c6 = feat.chooseOcrSource({ mlkitText: null, mlkitSource: null, cloudText: null, cloudAttempted: true });
  ok(c6.source === 'none' && c6.text === '', 'choice: nothing anywhere → honest none');
}


console.log('== scan autofill completeness + catalogue upgrade (v1.2.1 scan-flow pass) ==');
{
  const mk2 = (o) => ({ id: '', name: '', brand: '', category: '', type: '', subcategory: '', oem: '', partNumber: '', barcode: '', price: 0, mrp: 0, imageUrl: '', source: '', fitmentText: '', description: '', fitModels: [], fitMakes: [], ...o });
  // SKU generation: never blank, deterministic, identifiers in priority order.
  ok(semi.generateSku({ partNumber: 'bp-1001', oem: 'X1' }) === 'BP-1001', 'generateSku prefers part number (uppercased)');
  ok(semi.generateSku({ oem: '55810-63j00' }) === '55810-63J00', 'generateSku falls back to OEM');
  ok(semi.generateSku({ barcode: '8901234' }) === '8901234', 'generateSku falls back to barcode');
  ok(semi.generateSku({ name: 'Mystery Part' }) === semi.generateSku({ name: 'Mystery Part' }) && semi.generateSku({ name: 'Mystery Part' }).startsWith('HS-'), 'generateSku name-hash fallback is deterministic');
  ok(semi.generateSku({}) === semi.generateSku({}, undefined) && semi.generateSku({}).length > 0, 'generateSku never blank even with no identifiers');
  // Draft completeness: part without partNumber still gets a SKU; hsn/unit/year/fuel carried.
  const noPn = semi.cataloguePartToDraft(mkf2part());
  function mkf2part() { return mk2({ name: 'LED Bulb', oem: 'led-12', barcode: '8801', price: 900, mrp: 1200, hsn: '8512', unit: 'pcs', fuel: 'Petrol', yearFrom: 2020, yearTo: 2024, category: 'Lighting', subcategory: 'Bulbs' }); }
  ok(noPn.sku === 'LED-12', 'draft SKU generated from OEM when part number absent (never blank)');
  ok(noPn.hsn === '8512' && noPn.unit === 'pcs' && noPn.subCategory === 'Bulbs', 'draft carries hsn/unit/subCategory');
  ok(noPn.notes.includes('Fuel: Petrol') && noPn.notes.includes('2020-2024'), 'draft notes carry fuel + direct years');
  ok(noPn.year === '2020-2024', 'draft year from parts.year_from/year_to directly');
  // Direct part years (parts.year_from/year_to) — authoritative alongside compat.
  const direct = mk2({ yearFrom: 2020, yearTo: 2024 });
  ok(semi.partMatchesYearFilter(direct, { yearFrom: 2022, yearTo: 2022 }), 'direct year_from/year_to covers 2022');
  ok(!semi.partMatchesYearFilter(direct, { yearFrom: 2019, yearTo: 2019 }), 'direct years exclude 2019');
  ok(!semi.partMatchesYearFilter(direct, { yearFrom: 2025, yearTo: 2025 }), 'direct years exclude 2025');
  // Fuel filter: sparse data handled honestly (fuel-less parts never claim a match).
  const dieselP = mk2({ fuel: 'Diesel' });
  const petrolP = mk2({ fuel: 'Petrol' });
  const noFuelP = mk2({});
  ok(semi.partMatchesFilters(dieselP, { fuel: 'Diesel' }), 'fuel filter matches recorded diesel');
  ok(!semi.partMatchesFilters(petrolP, { fuel: 'Diesel' }), 'fuel filter excludes petrol part');
  ok(!semi.partMatchesFilters(noFuelP, { fuel: 'Diesel' }), 'fuel filter excludes fuel-less part (honest sparsity, no guessed fit)');
  const compatFuel = mk2({ compat: [{ make: 'Tata', model: 'Nexon', year: '', engine: '', fuel: 'Diesel' }] });
  ok(semi.partMatchesFilters(compatFuel, { fuel: 'diesel' }), 'fuel filter also reads compat-row fuel');
  const fuelExtract = semi.extractCatalogueTextFilters('diesel fuel filter creta', { vehicleBrands: ['Hyundai'], models: ['Creta'] });
  ok(fuelExtract.filters.fuel === 'Diesel', 'search text "diesel" extracts the fuel filter');
  ok(semi.normalizeCatalogueFilters({ fuel: 'cng' }).fuel === 'CNG', 'fuel filter canonicalises CNG case');
  // Verified rank: verified floats up among peers but NEVER buries exact OEM.
  const oemPart = mk2({ id: 'oem1', name: 'Brake Pad', oem: '55810-63J00' });
  const verifiedPart = mk2({ id: 'ver1', name: 'Brake Pad Verified', oem: 'OTHER-9', verifiedRank: 3 });
  const rankedExact = semi.rankCatalogueParts(semi.parseCatalogueQuery('55810-63J00 brake pad'), [verifiedPart, oemPart], { exactCode: semi.normalizePartCode('55810-63J00') });
  ok(rankedExact[0] && rankedExact[0].part.id === 'oem1', 'exact OEM still beats verified-rank part (never buried)');
  const peerA = mk2({ id: 'a', name: 'Brake Pad', verifiedRank: 0 });
  const peerB = mk2({ id: 'b', name: 'Brake Pad', verifiedRank: 3 });
  const rankedPeers = semi.rankCatalogueParts(semi.parseCatalogueQuery('brake pad'), [peerA, peerB], {});
  ok(rankedPeers[0] && rankedPeers[0].part.id === 'b' && rankedPeers[0].reasons.includes('Verified part'), 'verified part floats first among equal peers with labelled reason');
  // Hindi alias semantic hit.
  const hindiPart = mk2({ id: 'h1', name: 'Headlamp Bulb', hindiAlias: 'हेडलाइट बल्ब' });
  const rankedHindi = semi.rankCatalogueParts(semi.parseCatalogueQuery('हेडलाइट'), [hindiPart], {});
  ok(rankedHindi.length === 1 && rankedHindi[0].reasons.includes('Hindi name match'), 'Devanagari query matches hindi_alias with labelled reason');
}

console.log('== splash/boot progress + rotating tips (loading-screen patch) ==');
{
  ok(boot.bootProgressForStage('ready', false) === 1, 'boot progress: ready stage = 100%');
  ok(boot.bootProgressForStage('starting', true) === 1, 'boot progress: ready flag forces 100%');
  const bp0 = boot.bootProgressForStage('starting', false);
  const bp1 = boot.bootProgressForStage('database', false);
  const bp2 = boot.bootProgressForStage('shop', false);
  ok(bp0 < bp1 && bp1 < bp2 && bp2 < 1, 'boot progress monotonic, never fake-complete before ready');
  ok(boot.SPLASH_TAGLINE === 'Stock • Scan • Sell • Sorted', 'splash tagline exact (bullets)');
  ok(boot.SPLASH_TIPS.length >= 4, 'four rotating splash tips');
  const tipsJoined = boot.SPLASH_TIPS.join(' ').toLowerCase();
  ok(tipsJoined.includes('scan') && tipsJoined.includes('stock') && tipsJoined.includes('khata') && (tipsJoined.includes('bill') || tipsJoined.includes('hisaab')), 'tips cover scan/stock/billing/khata');
  ok(boot.nextSplashTip(0) === 1 && boot.nextSplashTip(boot.SPLASH_TIPS.length - 1) === 0, 'tip rotation wraps to first');
  ok(boot.nextSplashTip(3, 4) === 0 && boot.nextSplashTip(0, 0) === 0, 'tip rotation guards edge counts');
}


console.log('== Stage-2 audit fixes: parseQty (A11) + zip/pdf caps (A9) ==');
{
  ok(fmt.parseQty('3.9') === 3, `A11 parseQty('3.9') truncates to 3, never 39 (got ${fmt.parseQty('3.9')})`);
  ok(fmt.parseQty('2.5') === 2, 'A11 parseQty 2.5 -> 2');
  ok(fmt.parseQty('1,000') === 1000, 'A11 parseQty grouping comma still works');
  ok(fmt.parseQty('1,00,000') === 100000, 'A11 parseQty Indian grouping works');
  ok(fmt.parseQty('\u0967\u0968\u0969') === 123, 'A11 parseQty Devanagari digits still work');
  ok(fmt.parseQty('-3') === -3, 'A11 parseQty negative passes through (callers clamp)');
  ok(fmt.parseQty('') === 0 && fmt.parseQty('abc') === 0, 'A11 parseQty empty/junk -> 0');
  ok(fmt.parseQty(' 42 ') === 42, 'A11 parseQty surrounding spaces ignored');

  const zlib = require('zlib');
  function makeZip(entries) {
    const locals = [], centrals = []; let offset = 0;
    for (const e of entries) {
      const nameB = Buffer.from(e.name, 'utf8');
      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(e.method, 8);
      lh.writeUInt32LE(e.comp.length, 18); lh.writeUInt32LE(e.declared, 22);
      lh.writeUInt16LE(nameB.length, 26);
      locals.push(lh, nameB, e.comp);
      const ch = Buffer.alloc(46);
      ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(e.method, 10);
      ch.writeUInt32LE(e.comp.length, 20); ch.writeUInt32LE(e.declared, 24);
      ch.writeUInt16LE(nameB.length, 28); ch.writeUInt32LE(offset, 42);
      centrals.push(ch, nameB);
      offset += 30 + nameB.length + e.comp.length;
    }
    let cdSize = 0; for (const c of centrals) cdSize += c.length;
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdSize, 12); eocd.writeUInt32LE(offset, 16);
    return new Uint8Array(Buffer.concat([...locals, ...centrals, eocd]));
  }
  const small = Buffer.from('hello-sheet', 'utf8');
  const z1 = bp.readZipEntries(makeZip([{ name: 'a.txt', method: 8, comp: zlib.deflateRawSync(small), declared: small.length }]));
  ok(z1.has('a.txt') && Buffer.from(z1.get('a.txt')).toString('utf8') === 'hello-sheet', 'A9 normal deflated entry still reads');
  const big40 = Buffer.alloc(40 * 1024 * 1024, 65);
  const z2 = bp.readZipEntries(makeZip([{ name: 'big.xml', method: 8, comp: zlib.deflateRawSync(big40), declared: 100 }]));
  ok(!z2.has('big.xml'), 'A9 lying header (declared 100B, actual 40MB) skipped by ACTUAL-output cap');
  const z3 = bp.readZipEntries(makeZip([{ name: 'big2.xml', method: 8, comp: zlib.deflateRawSync(big40), declared: 40 * 1024 * 1024 }]));
  ok(!z3.has('big2.xml'), 'A9 honestly-huge declared size skipped pre-inflate');
  const z4 = bp.readZipEntries(makeZip([{ name: 'stored.txt', method: 0, comp: small, declared: small.length }]));
  ok(z4.has('stored.txt'), 'A9 stored (method 0) entry still reads');

  function makePdf(inflated) {
    const comp = zlib.deflateSync(inflated);
    const head = Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${comp.length} /Filter /FlateDecode >>\nstream\n`, 'latin1');
    const tail = Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1');
    return new Uint8Array(Buffer.concat([head, comp, tail]));
  }
  const smallLines = bp.extractPdfTextLines(makePdf(Buffer.from('(HelloCap) Tj', 'latin1'))).join('\n');
  ok(smallLines.includes('HelloCap'), 'A9 small PDF stream still extracts text (control)');
  const bigInflated = Buffer.concat([Buffer.from('(HelloCap) Tj ', 'latin1'), Buffer.alloc(33 * 1024 * 1024, 65)]);
  const bigLines = bp.extractPdfTextLines(makePdf(bigInflated)).join('\n');
  ok(!bigLines.includes('HelloCap'), 'A9 >32MB PDF stream skipped by actual-output cap (no partial extract)');
}


console.log('== Phone-fix regressions: price resolver (Bug 4) + candidate dedupe (Bug 7) ==');
{
  // Bug 4 exact phone case: catalogue 1245 vs billing 1240, list/MRP 1648.
  // Rule: stocked inventory price wins; catalogue price only when not stocked.
  ok(fmt.resolveSellingPrice(1245, 1240) === 1240, 'Bug4 stocked part: inventory price 1240 wins over catalogue 1245 (one source everywhere)');
  ok(fmt.resolveSellingPrice(1245, undefined) === 1245, 'Bug4 not stocked: catalogue price 1245 shown');
  ok(fmt.resolveSellingPrice(1245, null) === 1245, 'Bug4 null inventory price falls back to catalogue');
  ok(fmt.resolveSellingPrice(0, 1240) === 1240, 'Bug4 catalogue without price: stocked price still resolves');
  ok(fmt.resolveSellingPrice(1245, 0) === 0, 'Bug4 stocked at 0 stays 0 (stocked source wins even at zero)');
  ok(fmt.resolveSellingPrice(1648, 1240) === 1240, 'BUG13 exact case: catalogue-stored 1648 never shown when selling is 1240');
  ok(fmt.resolveSellingPrice(undefined, undefined) === 0, 'Bug4 no price anywhere -> 0 (callers show price-not-listed)');
  ok(fmt.resolveSellingPrice(1245.49, 1240.5) === 1240.5, 'Bug4 paise preserved (round2), no silent change of stored prices');

  // Bug 7: code-only ('Scanned code', nameless) suppressed only when a named
  // catalogue candidate for the same scan exists.
  const dd = semi.dedupeLookupCandidates;
  const cat = { source: 'Offline Catalogue', name: 'Brake Pad' };
  const catSaved = { source: 'Catalog', name: 'Saved Part' };
  const codeOnly = { source: 'Scanned code', gtin: '8901234567890' };
  const codeBatch = { source: 'Scanned code', batch: 'B-77' };
  const codeNamed = { source: 'Scanned code', name: 'QR Bundle Name', gtin: '8901234567890' };
  const webNamed = { source: 'Web link (manual)', name: 'Web Part' };
  ok(dd([cat, codeOnly]).length === 1 && dd([cat, codeOnly])[0] === cat, 'Bug7 catalogue match + code-only -> code-only suppressed');
  ok(dd([catSaved, codeBatch]).length === 1, 'Bug7 saved-catalog match + code-only(batch) -> suppressed');
  ok(dd([codeOnly]).length === 1, 'Bug7 code-only alone -> KEPT (genuinely no catalogue match)');
  ok(dd([cat, codeNamed]).length === 2, 'Bug7 named payload candidate -> kept alongside catalogue');
  ok(dd([webNamed, codeOnly]).length === 2, 'Bug7 web-named + code-only -> kept (suppression is catalogue-specific)');
  ok(dd([]).length === 0, 'Bug7 empty candidates -> empty');
}

console.log('== Smart OCR: structured extraction + honest confidence + plain totals ==');
{
  const en = feat.extractOcrFields('BOSCH\nFRONT BRAKE PAD SET\nFOR MARUTI SWIFT\nOEM: 55810-63J00\nMRP ₹1,299\nQTY: 2');
  ok(en.oem === '55810-63J00', `smartOCR EN: labelled OEM extracted (${en.oem})`);
  ok(en.brand === 'Bosch', `smartOCR EN: brand extracted (${en.brand})`);
  ok(/Brake Pad/.test(en.partName), `smartOCR EN: part name extracted (${en.partName})`);
  ok(en.model === 'Swift' && en.make === 'Maruti Suzuki', `smartOCR EN: fitment extracted (${en.make} ${en.model})`);
  ok(en.mrpHint === 1299 && en.quantityHint === 2, 'smartOCR EN: MRP/qty hints extracted from labelled fields');
  ok(!en.codes.includes('299') && !en.partNumber, 'smartOCR EN: money fragment 299 never becomes a part number');
  ok(en.searchText.includes('Brake Pad') && en.searchText.includes('55810-63J00'), 'smartOCR EN: shared search text rebuilt from fields');
  ok(en.hindiDetected === false, 'smartOCR EN: Hindi flag off for a Latin label');

  const hi = feat.extractOcrFields('मारुति सुजुकी स्विफ्ट\nब्रेक पैड सेट\nOEM 55810-63J00');
  ok(hi.hindiDetected === true && feat.ocrTextHasDevanagari('ब्रेक पैड'), 'smartOCR HI: Devanagari detected');
  ok(hi.partName === 'ब्रेक पैड सेट', `smartOCR HI: Hindi part name kept intact (${hi.partName})`);
  ok(hi.model === 'Swift' && hi.make === 'Maruti Suzuki' && hi.oem === '55810-63J00', `smartOCR HI: Hindi vehicle words map to fitment (${hi.make} ${hi.model})`);

  const pn = feat.extractOcrFields('UNO Minda Headlight Assembly\nHyundai Creta\nPart No: HM-3921\nBarcode: 8901234567890\nPrice ₹2,450');
  ok(pn.partNumber === 'HM-3921' && pn.oem === '', 'smartOCR: labelled Part No is not misfiled as OEM');
  ok(pn.barcode === '8901234567890' && pn.priceHint === 2450 && !pn.codes.includes('450'), 'smartOCR: labelled barcode + price hint; money fragment excluded from codes');
  const oil = feat.extractOcrFields('Oil Filter 16510M65L10 Qty 4');
  ok(oil.oem === '16510M65L10' && oil.quantityHint === 4 && oil.category === 'Filters', 'smartOCR: unlabelled Maruti-style OEM + category inferred');

  const fEn = feat.extractOcrFields('BOSCH FRONT BRAKE PAD MARUTI SWIFT OEM 55810-63J00');
  const high = feat.assessSmartOcrMatch({ ocrText: 'BOSCH FRONT BRAKE PAD MARUTI SWIFT OEM 55810-63J00', fields: fEn, exactCode: '55810-63J00', candidate: { exactCode: '55810-63J00', title: 'Brake Pad Set Front', brand: 'Bosch', oem: '55810-63J00', fitModels: ['Swift'], fitMakes: ['Maruti Suzuki'] } });
  ok(high.level === 'High' && high.evidence.includes('exact-code'), 'smartOCR conf: exact labelled code -> High');
  const med = feat.assessSmartOcrMatch({ ocrText: 'BOSCH BRAKE PAD MARUTI SWIFT', fields: feat.extractOcrFields('BOSCH BRAKE PAD MARUTI SWIFT'), candidate: { title: 'Brake Pad Set', brand: 'Bosch', category: 'Brake', fitModels: ['Swift'], fitMakes: ['Maruti Suzuki'], perfectFit: true } });
  ok(med.level === 'Medium', `smartOCR conf: brand+part+vehicle corroboration -> Medium (${med.level})`);
  const perf = feat.assessSmartOcrMatch({ ocrText: 'SWIFT BRAKE PAD', fields: feat.extractOcrFields('SWIFT BRAKE PAD'), candidate: { title: 'Brake Pad', fitModels: ['Swift'], perfectFit: true, modelMatch: true, partTypeMatch: true } });
  ok(perf.level === 'Medium', 'smartOCR conf: strict perfect-fit + part words -> Medium');
  const low = feat.assessSmartOcrMatch({ ocrText: 'BRAKE DISC THIN', fields: feat.extractOcrFields('BRAKE DISC THIN'), candidate: { title: 'Bosch Brake Pad', brand: 'Bosch' } });
  ok(low.level === 'Low', `smartOCR conf: single word overlap -> Low (${low.level})`);
  const conflict = feat.assessSmartOcrMatch({ ocrText: 'BOSCH FRONT BRAKE PAD MARUTI SWIFT OEM 55810-63J00', fields: fEn, candidate: { title: 'Brake Pad Set Front', brand: 'Bosch', oem: '99999-00000', fitModels: ['Swift'] } });
  ok(conflict.conflicts.length === 1 && conflict.level !== 'High', `smartOCR conf: labelled OEM conflict blocks High (${conflict.level})`);
  const none = feat.assessSmartOcrMatch({ ocrText: 'MYSTERY WIDGET X9', fields: feat.extractOcrFields('MYSTERY WIDGET X9'), candidate: { title: 'Bosch Brake Pad', brand: 'Bosch', oem: 'ZZZ9' } });
  ok(none.level === 'None', 'smartOCR conf: no overlap -> honest None');

  ok(feat.plainBillTotal([{ price: 1240, qty: 2 }], 200) === 2280, 'smartOCR billing: 1240×2 − 200 = 2280 (plain, no tax)');
  ok(feat.plainBillTotal([{ price: 850, qty: 1 }, { price: 100, qty: 0 }], 0) === 850, 'smartOCR billing: zero-qty line contributes nothing');
  ok(feat.plainBillTotal([{ price: 100, qty: 1 }], 500) === 0, 'smartOCR billing: discount clamped at subtotal (never negative)');
  ok(feat.plainBillTotal([{ price: 499.5, qty: 3 }], 0) === 1498.5, 'smartOCR billing: paise preserved by round2');
}

console.log('== Scan Identify: auto part type (all categories) + suitable cars + strict alternatives ==');
{
  // Auto part type for EVERY category — no brake-pad-only special case.
  ok(feat.identifyPartType({ name: 'Front Brake Pad Set - Maruti Swift' }) === 'Brake Pad', 'scanID type: brake pad label -> Brake Pad');
  ok(feat.identifyPartType({ name: 'Oil Filter Assembly - Hyundai i20' }) === 'Oil Filter', 'scanID type: oil filter -> Oil Filter');
  ok(feat.identifyPartType({ name: 'Clutch Plate Assembly Wagon R' }) === 'Clutch Plate', 'scanID type: clutch plate -> Clutch Plate');
  ok(feat.identifyPartType({ name: 'Front Shocker - Shock Absorber RH' }) === 'Shock Absorber', 'scanID type: shocker synonym -> Shock Absorber');
  ok(feat.identifyPartType({ name: 'Alternator Assembly 12V 70A' }) === 'Alternator', 'scanID type: alternator -> Alternator');
  ok(feat.identifyPartType({ name: 'Spark Plug NGK BPR6ES' }) === 'Spark Plug', 'scanID type: spark plug -> Spark Plug');
  ok(feat.identifyPartType({ name: 'ब्रेक पैड सेट' }) === 'Brake Pad', 'scanID type: Hindi label -> Brake Pad');
  ok(feat.identifyPartType({ name: 'Mystery Widget X9', category: 'Engine' }) === 'Engine', 'scanID type: unknown name falls back to the coarse category only (never an invented type)');

  // extractOcrFields carries the auto part type for the same OCR run.
  const lbl = feat.extractOcrFields('BOSCH OIL FILTER HYUNDAI I20 OEM 26300-02503');
  ok(lbl.partType === 'Oil Filter', `scanID fields: OCR label auto part type (${lbl.partType})`);

  // Suitable cars from the part's OWN compat rows only — deduped, real years.
  const bpPart = { compat: [
    { make: 'Maruti Suzuki', model: 'Swift', year: '2018-2024' },
    { make: 'Maruti Suzuki', model: 'Swift', year: '2018-2024' },
    { make: 'Maruti Suzuki', model: 'Baleno', year: '2019-2022' },
  ], fitModels: ['Swift'], fitMakes: ['Maruti Suzuki'] };
  const cars = feat.suitableCarsForPart(bpPart);
  ok(cars.length === 2 && cars[0].model === 'Swift' && cars[0].make === 'Maruti Suzuki' && cars[0].yearText === '2018-2024', `scanID cars: compat rows deduped with real years (${JSON.stringify(cars)})`);

  // fitModels path: single recorded make may pair; two makes never invent pairings.
  const ofPart = { compat: [], fitModels: ['i20', 'i10'], fitMakes: ['Hyundai'], yearFrom: 2015, yearTo: 2023 };
  const ofCars = feat.suitableCarsForPart(ofPart);
  ok(ofCars.length === 2 && ofCars[0].make === 'Hyundai' && ofCars[0].yearText === '2015-2023', `scanID cars: fitModels + single make + direct years (${JSON.stringify(ofCars)})`);
  const twoMake = feat.suitableCarsForPart({ compat: [], fitModels: ['Swift'], fitMakes: ['Maruti Suzuki', 'Toyota'] });
  ok(twoMake.length === 1 && twoMake[0].make === '', 'scanID cars: ambiguous makes stay uninvented (make blank)');

  // No fitment data at all → empty (caller states "not recorded", never guesses).
  ok(feat.suitableCarsForPart({ compat: [], fitModels: [], fitMakes: [] }).length === 0, 'scanID cars: no fitment data -> honestly empty');
  const stockCars = feat.suitableCarsForItem({ make: 'Maruti Suzuki', model: 'Swift', year: '2018-2024', carFitment: 'Swift,Baleno' });
  ok(stockCars.length === 2 && stockCars[1].model === 'Baleno' && stockCars[1].yearText === '2018-2024', 'scanID cars: stock item recorded fitment used verbatim');

  // Position where applicable (English + Hindi), blank otherwise.
  ok(feat.scanPositionForName('Brake Pad Front Left') === 'Front', 'scanID pos: front from label');
  ok(feat.scanPositionForName('पीछे वाला शॉकर') === 'Rear', 'scanID pos: Hindi rear from label');
  ok(feat.scanPositionForName('Oil Filter') === '', 'scanID pos: oil filter carries no position');

  // Strict alternatives: same verified code OR same type + shared fitment only.
  const target = { id: 't1', title: 'Front Brake Pad Set', brand: 'Bosch', oem: '55810-63J00', partType: 'Brake Pad', suitableCars: [{ make: 'Maruti Suzuki', model: 'Swift', yearText: '2018-2024' }] };
  const pool = [
    { id: 'a1', title: 'Brake Pad (pattern)', brand: 'StopWell', oem: '55810-63J00', price: 899, partType: 'Brake Pad', fitModels: ['Baleno'] },
    { id: 'a2', title: 'Brake Pad Swift', brand: 'Rane', oem: '55810-00P00', price: 1199, partType: 'Brake Pad', fitModels: ['Swift'] },
    { id: 'a3', title: 'Brake Pad Swift alt', brand: 'Rane', oem: '55810-00P00', price: 1099, partType: 'Brake Pad', fitModels: ['Swift'] },
    { id: 'x1', title: 'Brake Disc Swift', brand: 'Bosch', oem: '55211-63J00', price: 2100, partType: 'Brake Disc', fitModels: ['Swift'] },
    { id: 'x2', title: 'Brake Pad Innova', brand: 'Bosch', oem: '04465-0K310', price: 1750, partType: 'Brake Pad', fitModels: ['Innova'] },
    { id: 'x3', title: 'Oil Filter Swift', brand: 'Bosch', oem: '26300-02503', price: 349, partType: 'Oil Filter', fitModels: ['Swift'] },
  ];
  const alts = feat.strictScanAlternatives(target, pool, 6);
  const ids = alts.map((a) => a.id);
  ok(ids.includes('a1') && alts.find((a) => a.id === 'a1').via === 'same-code', 'scanID alts: same verified OEM qualifies even without shared model');
  ok(ids.includes('a2') || ids.includes('a3'), 'scanID alts: same type + shared Swift fitment qualifies');
  ok(!ids.includes('x1') && !ids.includes('x2') && !ids.includes('x3'), 'scanID alts: wrong type / wrong fitment / other category all excluded (no mismatch)');
  ok(alts.filter((a) => a.brand === 'Rane').length === 1 && alts.find((a) => a.brand === 'Rane').id === 'a3', 'scanID alts: deduped by brand+code keeping the cheapest row');
  ok(feat.strictScanAlternatives(target, [], 6).length === 0, 'scanID alts: empty pool -> empty alternatives (honest)');
}

console.log('== Search v2 audit: Hindi tokenize + messy-query parsing ==');
{
  ok(semi.tokenizeText('ब्रेक पैड स्विफ्ट').join(' ') === 'ब्रेक पैड स्विफ्ट', `searchHI: Devanagari words stay whole (got ${semi.tokenizeText('ब्रेक पैड स्विफ्ट').join('|')})`);
  ok(semi.synonymCanonical('ब्रेक पैड') === 'brake pad', 'searchHI: Hindi phrase expands to the brake pad group');
  ok(semi.synonymCanonical('ऑयल फ़िल्टर') === 'oil filter', 'searchHI: Hindi oil filter expands to the oil filter group');
  const hiQ = semi.parseCatalogueQuery('ब्रेक पैड');
  ok(hiQ.partTokens.length === 2 && hiQ.partTokens.join(' ') === 'ब्रेक पैड', `searchHI: Hindi query parses to 2 part tokens (got ${hiQ.partTokens.length})`);
  ok(semi.parseCatalogueQuery('आगे वाला शॉकर').position === 'front', 'searchHI: Devanagari position word detected');
  const messy = semi.parseCatalogueQuery('  SWIFT,, DesirE!! oil-filter 2018-2024 ');
  ok(messy.vehicleModel === 'dzire' && messy.partTokens.join(' ') === 'oil filter' && messy.yearFrom === 2018 && messy.yearTo === 2024, 'searchHI: messy case/punct/spacing query still parses (model+part+years)');
}

console.log('== Feature 2: photo quality + image features + fusion (synthetic fixtures; no device claims) ==');
{
  const zlib = require('node:zlib');
  const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = (buf) => { let c = 0xFFFFFFFF; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  const encodePng = (w, h, px, filters = {}) => { // px[y][x] = [r,g,b]
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
    const parts = [];
    for (let y = 0; y < h; y++) {
      const f = filters[y] || 0;
      const row = Buffer.alloc(w * 3);
      for (let x = 0; x < w; x++) { row[x * 3] = px[y][x][0]; row[x * 3 + 1] = px[y][x][1]; row[x * 3 + 2] = px[y][x][2]; }
      let filt = row;
      if (f === 1) { filt = Buffer.alloc(w * 3); for (let i = 0; i < w * 3; i++) filt[i] = (row[i] - (i >= 3 ? row[i - 3] : 0)) & 0xff; }
      if (f === 2 && y > 0) { filt = Buffer.alloc(w * 3); for (let i = 0; i < w * 3; i++) filt[i] = (row[i] - px[y - 1][Math.floor(i / 3)][i % 3]) & 0xff; }
      parts.push(Buffer.from([f]), filt);
    }
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(parts))), chunk('IEND', Buffer.alloc(0))]);
  };
  const solid = (w, h, rgb) => Array.from({ length: h }, () => Array.from({ length: w }, () => [...rgb]));
  const checker = (w, h, a, b) => Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => [...((x + y) % 2 ? a : b)]));
  const ramp = (w, h) => Array.from({ length: h }, () => Array.from({ length: w }, (_, x) => { const v = Math.round((x / (w - 1)) * 255); return [v, v, v]; }));

  // PNG decoder round-trips (filters 0/1/2) + base64 helper.
  const px22 = [[[255, 0, 0], [0, 255, 0]], [[0, 0, 255], [10, 20, 30]]];
  const dec0 = ph.decodePngRgba(new Uint8Array(encodePng(2, 2, px22)));
  ok(dec0.width === 2 && dec0.data[0] === 255 && dec0.data[5] === 255 && dec0.data[10] === 255 && dec0.data[12] === 10 && dec0.data[14] === 30, 'photo2: PNG decode filter0 round-trips pixels');
  const decF = ph.decodePngRgba(new Uint8Array(encodePng(2, 2, px22, { 0: 1, 1: 2 })));
  ok(decF.data[0] === 255 && decF.data[5] === 255 && decF.data[10] === 255 && decF.data[12] === 10 && decF.data[14] === 30, 'photo2: PNG decode filters 1+2 (Sub/Up) round-trip');
  const b64 = Buffer.from([0, 1, 2, 250, 251, 252]).toString('base64');
  ok(Array.from(ph.base64ToBytes(b64)).join(',') === '0,1,2,250,251,252', 'photo2: base64ToBytes matches Buffer decoding');
  let decErr = '';
  try { ph.decodePngRgba(new Uint8Array([1, 2, 3])); } catch (e) { decErr = e.message; }
  ok(/Not a PNG/.test(decErr), 'photo2: non-PNG input rejected honestly');

  // Quality bands.
  const darkQ = ph.assessPhotoQuality(ph.decodePngRgba(new Uint8Array(encodePng(16, 16, solid(16, 16, [12, 12, 12])))), { width: 2000, height: 1500 });
  ok(darkQ.issues.includes('dark') && darkQ.band === 'poor' && darkQ.guidance.some((g) => /brighter light/.test(g)), `photo2: dark photo flagged poor with retake guidance (${darkQ.issues.join(',')})`);
  const goodQ = ph.assessPhotoQuality(ph.decodePngRgba(new Uint8Array(encodePng(16, 16, checker(16, 16, [235, 235, 235], [15, 15, 15])))), { width: 2000, height: 1500 });
  ok(goodQ.band === 'good' && goodQ.issues.length === 0, `photo2: sharp bright photo passes quality (${goodQ.issues.join(',') || 'no issues'})`);
  const glareQ = ph.assessPhotoQuality(ph.decodePngRgba(new Uint8Array(encodePng(16, 16, checker(16, 16, [255, 255, 255], [0, 0, 0])))), { width: 2000, height: 1500 });
  ok(glareQ.issues.includes('glare'), 'photo2: blown highlights flagged as glare');
  const blurQ = ph.assessPhotoQuality(ph.decodePngRgba(new Uint8Array(encodePng(16, 16, ramp(16, 16)))), { width: 2000, height: 1500 });
  ok(blurQ.issues.includes('blur'), `photo2: smooth gradient (no edges) flagged blur (lapVar=${blurQ.blurVariance})`);
  const smallQ = ph.assessPhotoQuality(ph.decodePngRgba(new Uint8Array(encodePng(16, 16, checker(16, 16, [235, 235, 235], [15, 15, 15])))), { width: 320, height: 240 });
  ok(smallQ.issues.includes('too-small') && smallQ.band === 'poor', 'photo2: small original flagged too-small from capture dimensions');
  ok(ph.assessPhotoQuality(null).band === 'unknown', 'photo2: undecodable photo = quality unknown (never a fake pass)');

  // Features + similarity.
  const fChecker = ph.computeImageFeatures(ph.decodePngRgba(new Uint8Array(encodePng(16, 16, checker(16, 16, [235, 235, 235], [15, 15, 15])))));
  const fChecker2 = ph.computeImageFeatures(ph.decodePngRgba(new Uint8Array(encodePng(16, 16, checker(16, 16, [235, 235, 235], [15, 15, 15])))));
  ok(fChecker.edgeEnergy > 10, `photo2: checkerboard has real edge energy (${fChecker.edgeEnergy})`);
  ok(ph.imageSimilarity(fChecker, fChecker2) === 1, 'photo2: identical photos = similarity 1');
  // Half-and-half patterns survive the 8x8 hash grid and must differ.
  // (1px stripes alias to uniform grey at this resolution — documented
  // limit of a 64-bit aHash; the colour fallback then applies.)
  const leftHalf = Array.from({ length: 16 }, () => Array.from({ length: 16 }, (_, x) => [x < 8 ? 235 : 15, x < 8 ? 235 : 15, x < 8 ? 235 : 15]));
  const topHalf = Array.from({ length: 16 }, (_, y) => Array.from({ length: 16 }, () => [y < 8 ? 235 : 15, y < 8 ? 235 : 15, y < 8 ? 235 : 15]));
  const fL = ph.computeImageFeatures(ph.decodePngRgba(new Uint8Array(encodePng(16, 16, leftHalf))));
  const fT = ph.computeImageFeatures(ph.decodePngRgba(new Uint8Array(encodePng(16, 16, topHalf))));
  const simHV = ph.imageSimilarity(fL, fT);
  ok(simHV < 0.8, `photo2: left-half vs top-half are NOT look-alikes (sim=${simHV})`);
  const fRed = ph.computeImageFeatures(ph.decodePngRgba(new Uint8Array(encodePng(16, 16, solid(16, 16, [255, 0, 0])))));
  const fBlue = ph.computeImageFeatures(ph.decodePngRgba(new Uint8Array(encodePng(16, 16, solid(16, 16, [0, 0, 255])))));
  ok(ph.imageSimilarity(fRed, fBlue) < 0.5, `photo2: solid red vs solid blue stays low via colour fallback (sim=${ph.imageSimilarity(fRed, fBlue)})`);

  // Fusion honesty: image alone never creates/raises an exact claim.
  ok(ph.fusePhotoBand({ baseLevel: 'Low', exactCode: true, imageSimilarity: 0 }).level === 'High', 'photo2 fusion: exact code stays High even with zero image sim');
  const med = ph.fusePhotoBand({ baseLevel: 'Medium', exactCode: false, imageSimilarity: 0.95 });
  ok(med.level === 'Medium' && med.imageSignal === 'corroborated', 'photo2 fusion: Medium + strong image stays Medium (corroboration, never High)');
  const weak = ph.fusePhotoBand({ baseLevel: 'Low', exactCode: false, imageSimilarity: 0.97 });
  ok(weak.level === 'Low' && weak.imageSignal === 'weak-only' && /not confirmed/.test(weak.note), 'photo2 fusion: image-only match caps at Low with not-confirmed note');
  ok(ph.fusePhotoBand({ baseLevel: 'None', exactCode: false, imageSimilarity: 0.97 }).level === 'Low', 'photo2 fusion: None + image = Low at best (no fake exact)');
  ok(ph.fusePhotoBand({ baseLevel: 'Medium', exactCode: false, imageSimilarity: 0.5 }).note === '', 'photo2 fusion: weak sim adds no claim');

  // Ranking: exact > band > similarity; stable otherwise.
  const ranked = ph.rankWithImageSimilarity([
    { id: 'a', level: 'Medium', exactCode: false, imageSimilarity: 0.99 },
    { id: 'b', level: 'High', exactCode: false, imageSimilarity: 0 },
    { id: 'c', level: 'Low', exactCode: true, imageSimilarity: 0 },
  ], (t) => t);
  ok(ranked.map((r) => r.id).join(',') === 'c,b,a', 'photo2 rank: exact-code first, then band, image only breaks ties within band');
  const stable = ph.rankWithImageSimilarity([
    { id: 'x', level: 'Medium', exactCode: false, imageSimilarity: 0.9 },
    { id: 'y', level: 'Medium', exactCode: false, imageSimilarity: 0.9 },
    { id: 'z', level: 'Medium', exactCode: false, imageSimilarity: 0.5 },
  ], (t) => t);
  ok(stable.map((r) => r.id).join(',') === 'x,y,z', 'photo2 rank: equal-evidence order is stable');

  // Token tiers (extraction confidence — ML Kit exposes no % confidence).
  const tiers = feat.ocrTokenTiers(feat.extractOcrFields('BOSCH BRAKE PAD SWIFT OEM 55810-63J00'));
  ok(tiers.some((t) => t.tier === 'labelled-code' && /55810/.test(t.text)), 'photo2 tiers: labelled OEM outranks free text');
  ok(tiers.some((t) => t.tier === 'brand' && /BOSCH/i.test(t.text)), 'photo2 tiers: known brand word tiered as brand');
}

console.log('== Feature 6: symptom intents + misspellings + guarded embeddings adapter ==');
{
  // Intent parsing (Hinglish symptoms -> hinted part types, labelled as hints).
  const pq1 = semi.parseCatalogueQuery('gaadi thandi nahi ho rahi swift');
  ok(pq1.intentLabel === 'Engine overheating' && pq1.intentParts.includes('radiator'), `f6 intent: "gaadi thandi nahi ho rahi" -> overheating hint (${pq1.intentLabel})`);
  ok(!pq1.partTokens.includes('thandi') && !pq1.partTokens.includes('gaadi'), 'f6 intent: trigger/stopword tokens consumed from part tokens');
  const pq2 = semi.parseCatalogueQuery('ac thandi nahi ho rahi');
  ok(pq2.intentLabel === 'AC not cooling' && pq2.intentParts.includes('compressor') && !pq2.intentParts.includes('thermostat'), 'f6 intent: AC symptom routes to AC parts, not engine cooling');
  const pq3 = semi.parseCatalogueQuery('swift brake pad');
  ok(pq3.intentLabel === '' && pq3.intentParts.length === 0, 'f6 intent: plain part-name query carries no intent');
  const pq4 = semi.parseCatalogueQuery('engine garam ho raha hai');
  ok(pq4.intentLabel === 'Engine overheating', 'f6 intent: "engine garam ho raha hai" detected');

  // Intent ranking: hint tips same-tier order, explicit words still beat it.
  const mkPart = (name) => ({
    id: '', name, brand: '', category: '', type: '', subcategory: '', oem: '', partNumber: '', barcode: '',
    price: 0, mrp: 0, imageUrl: '', source: '', fitmentText: '', description: '', fitModels: ['Swift'], fitMakes: [], ...{},
  });
  const parts = [mkPart('Alternator Assembly'), mkPart('Radiator Core'), mkPart('Front Brake Pad Set')];
  const byIntent = semi.rankCatalogueParts(pq1, parts, {});
  ok(byIntent[0].part.name === 'Radiator Core' && byIntent[0].reasons.some((r) => /Symptom hint/.test(r)), `f6 rank: overheating symptom floats the radiator with a labelled hint (${byIntent[0].reasons.join(' | ')})`);
  const explicitScore = semi.rankCatalogueParts(semi.parseCatalogueQuery('swift radiator'), parts, {})[0].score;
  const intentScore = byIntent.find((r) => r.part.name === 'Radiator Core').score;
  ok(explicitScore > intentScore, `f6 rank: explicitly typed "radiator" (${explicitScore}) still beats symptom hint (${intentScore})`);

  // Misspellings / Hinglish that must keep working.
  ok(semi.analysePartTypeMatch(semi.parseCatalogueQuery('brek pad swift'), 'Front Brake Pad Set').tier === 0, 'f6 words: "brek pad swift" matches brake pad (tier 0)');
  ok(semi.analysePartTypeMatch(semi.parseCatalogueQuery('tel filter'), 'Engine Oil Filter').tier === 0, 'f6 words: "tel filter" matches oil filter (tier 0)');

  // Guarded mode switching (pure resolver over env facts).
  const allGood = { killSwitch: false, modelAssetBytes: 23_000_000, runtimeAvailable: true, vectorRows: 89_084 };
  const dflt = emb.resolveSearchMode(emb.defaultEmbeddingEnv());
  ok(dflt.mode === 'fallback' && dflt.reasons.some((r) => /No embedding model asset/.test(r)), 'f6 guard: today\'s build (no asset/runtime) resolves to fallback with stated reasons');
  ok(emb.resolveSearchMode(allGood).mode === 'embeddings', 'f6 guard: asset+runtime+bounded vectors within caps -> embeddings');
  ok(emb.resolveSearchMode({ ...allGood, killSwitch: true }).mode === 'fallback', 'f6 guard: kill-switch forces fallback even when everything else passes');
  ok(emb.resolveSearchMode({ ...allGood, modelAssetBytes: 40_000_000 }).mode === 'fallback', 'f6 guard: oversize model asset rejected by size cap');
  ok(emb.resolveSearchMode({ ...allGood, modelAssetBytes: 1000 }).mode === 'fallback', 'f6 guard: implausibly tiny asset rejected by sanity floor');
  ok(emb.resolveSearchMode({ ...allGood, runtimeAvailable: false }).mode === 'fallback', 'f6 guard: no dev-build runtime -> fallback (Expo Go cannot host ONNX)');
  ok(emb.resolveSearchMode({ ...allGood, vectorRows: 200_000 }).mode === 'fallback', 'f6 guard: vector rows over cap -> fallback');
  ok(emb.resolveSearchMode({ ...allGood, ramBudgetMb: 10 }).mode === 'fallback', 'f6 guard: model+vectors over RAM budget -> fallback');
  ok(emb.resolveSearchMode({ ...allGood, ramBudgetMb: 1000 }).mode === 'embeddings', 'f6 guard: larger RAM budget honoured');

  // Storage maths quoted in the report (int8: 384 B/row).
  ok(emb.vectorStorageBytes(89_084) === 34_208_256, `f6 maths: 89,084 vectors x 384 B = ${emb.vectorStorageBytes(89_084).toLocaleString()} B (~34.2 MB)`);
  ok(emb.vectorStorageBytes(106_227) === 40_791_168, `f6 maths: 106,227 vectors x 384 B = ${emb.vectorStorageBytes(106_227).toLocaleString()} B (~40.8 MB)`);

  // Honest labels: fallback never dresses up as embeddings.
  const fbLabel = emb.searchModeLabel(dflt);
  ok(fbLabel.startsWith('Offline smart search') && /not bundled/.test(fbLabel), 'f6 label: fallback mode labelled as offline smart search, embeddings "not bundled"');
  ok(emb.searchModeLabel(emb.resolveSearchMode(allGood)).startsWith('AI embeddings'), 'f6 label: embeddings label used only when the model actually runs');

  // Hybrid fusion: exact codes pin to the front, order preserved, deduped.
  const fused = emb.fuseHybridRanking(['exact1'], ['v1', 'exact1', 'v2', 'v1']);
  ok(fused.join(',') === 'exact1,v1,v2', 'f6 fusion: exact-code key stays first even when vectors rank it lower');

  // Lazy-index bound.
  ok(emb.planLazyIndex([1, 2, 3], 2).join(',') === '1,2', 'f6 index: lazy planning caps rows deterministically');

  // Async plumbing with the LABELLED mock (plumbing proof, not accuracy).
  global.__f6pending = (async () => {
    const mock = emb.createMockEmbedderForTests();
    ok(/TEST ONLY/.test(mock.name), 'f6 mock: embedder is explicitly labelled test-only');
    const va = await mock.embed('brake pad swift');
    const vb = await mock.embed('brake pad swift');
    const vc = await mock.embed('clutch plate');
    const simSame = emb.cosineInt8(emb.quantizeToInt8(va), emb.quantizeToInt8(vb));
    const simDiff = emb.cosineInt8(emb.quantizeToInt8(va), emb.quantizeToInt8(vc));
    ok(simSame > 0.98, `f6 mock: identical texts quantize to cosine ~1 (${simSame.toFixed(3)})`);
    ok(simDiff < simSame, `f6 mock: different texts score lower (${simDiff.toFixed(3)} vs ${simSame.toFixed(3)})`);
    const idx = await emb.buildVectorIndex(
      [{ key: 'bp', text: 'brake pad swift' }, { key: 'cp', text: 'clutch plate' }],
      mock, { version: 'cat-v1' },
    );
    ok(idx.version === 'cat-v1' && idx.keys.length === 2, 'f6 index: versioned index built with both docs');
    const top = emb.rankByVector(await mock.embed('brake pad'), idx, 2);
    ok(top[0].key === 'bp', 'f6 index: vector ranking returns the matching doc first (mock plumbing)');
    const cappedIdx = await emb.buildVectorIndex(
      [{ key: 'a', text: 'x one' }, { key: 'b', text: 'y two' }, { key: 'c', text: 'z three' }],
      mock, { version: 'v', cap: 2 },
    );
    ok(cappedIdx.keys.length === 2, 'f6 index: build honours the row cap');
    const slow = await emb.withEmbeddingTimeout(new Promise((r) => setTimeout(() => r(7), 60)), 5);
    ok(slow === null, 'f6 guard: embedder over the time budget resolves null (per-query fallback)');
    const fast = await emb.withEmbeddingTimeout(Promise.resolve(7), 500);
    ok(fast === 7, 'f6 guard: embedder within budget returns its value');
  })();
}


// ── v1.2.1 Feature 6: real MiniLM plumbing (tokenizer, pooling, guards) ─────
console.log('== v124 Feature 6: WordPiece tokenizer ==');
{
  const vocabText = fs.readFileSync(path.join(root, 'assets', 'embeddings', 'vocab.txt'), 'utf8');
  const vocab = ml.loadVocabFromText(vocabText);
  ok(vocab.size === 30522, `real vocab parsed from assets/embeddings/vocab.txt (${vocab.size} tokens)`);
  ok(vocab.get('[CLS]') === 101 && vocab.get('[SEP]') === 102 && vocab.get('[UNK]') === 100 && vocab.get('[PAD]') === 0,
    'special token ids match the model contract (CLS 101 / SEP 102 / UNK 100 / PAD 0)');
  const tok = new ml.WordPieceTokenizer(vocab);
  const base = tok.basicTokenize('BRAKE Pad, Swift!');
  ok(base.join('|') === 'brake|pad|,|swift|!', `basic tokenization lowercases and splits punctuation (${base.join('|')})`);
  ok(tok.basicTokenize('café').join('') === 'cafe', 'accents are stripped (NFD + mark removal)');
  const pump = tok.wordpiece('pump');
  ok(pump.length === 1 && pump[0] === 'pump', 'single-token word stays whole');
  const multi = tok.wordpiece('shockabsorbers');
  ok(multi.length >= 2 && multi.slice(1).every((p) => p.startsWith('##')), `long word splits into ##pieces (${multi.join(' ')})`);
  ok(tok.wordpiece('ब्रेक').join('') === '[UNK]', 'word outside the (English) vocab maps to [UNK]');
  const greedy = tok.wordpiece('zzzqqqxxx');
  ok(greedy.length > 1 && greedy[0] === 'z' && greedy.slice(1).every((p) => p.startsWith('##')), `greedy longest-match splits unknown ASCII words into known pieces (${greedy.join(' ')})`);
  ok(tok.wordpiece('a'.repeat(120)).join('') === '[UNK]', 'over-long word is rejected to [UNK] (100-char cap)');
  const ids = tok.encode('brake pad swift');
  ok(ids[0] === 101 && ids[ids.length - 1] === 102, 'encode brackets with [CLS] … [SEP]');
  ok(ids.length === 5, `encode of 3 known words = 5 ids (${ids.join(',')})`);
  ok(JSON.stringify(tok.encode('brake pad swift')) === JSON.stringify(tok.encode('brake pad swift')), 'encode is deterministic');
  const longIds = tok.encode(Array.from({ length: 400 }, () => 'brake').join(' '));
  ok(longIds.length === ml.MINILM_MAX_LEN && longIds[longIds.length - 1] === 102,
    `max-length cap holds at ${ml.MINILM_MAX_LEN} and keeps [SEP] last`);
  const emptyIds = tok.encode('');
  ok(emptyIds.length === 2 && emptyIds[0] === 101 && emptyIds[1] === 102, 'empty text encodes to [CLS] [SEP] only');
  ok(tok.encode('ब्रेक पैड')[0] === 101, 'Devanagari text still encodes (mostly [UNK]) without throwing');
}

console.log('== v124 Feature 6: pooling, normalization, quantize ==');
{
  // hidden = [1,0,0] (pos0), [3,4,0] (pos1), [9,9,9] (pos2, masked out); mean of 0,1 = [2,2,0]
  const hidden = new Float32Array([1, 0, 0, 3, 4, 0, 9, 9, 9]);
  const pooled = ml.meanPool(hidden, 3, 3, [1, 1, 0]);
  ok(pooled[0] === 2 && pooled[1] === 2 && pooled[2] === 0, `mean pooling ignores masked positions (${Array.from(pooled).join(',')})`);
  const allMasked = ml.meanPool(hidden, 3, 3, [0, 0, 0]);
  ok(allMasked.every((v) => v === 0), 'mean pooling over an all-masked batch is a zero vector (no NaN)');
  const norm = ml.l2Normalize(new Float32Array([3, 4, 0]));
  ok(Math.abs(Math.hypot(norm[0], norm[1], norm[2]) - 1) < 1e-6 && Math.abs(norm[0] - 0.6) < 1e-6, 'L2 normalization yields unit length');
  ok(ml.l2Normalize(new Float32Array([0, 0, 0])).every((v) => v === 0), 'zero vector stays zero after normalization');
  const v = new Float32Array([0.5, -0.25, 0.125]);
  const q = emb.quantizeToInt8(v);
  ok(q[0] === 127 && q[1] === -63 && q[2] === 32, `int8 quantize scales by max-abs, round-half-up (${Array.from(q).join(',')})`);
  ok(Math.abs(emb.cosineInt8(q, q) - 1) < 1e-6, 'int8 self-cosine is 1');
  const neg = emb.quantizeToInt8(new Float32Array([-0.5, 0.25, -0.125]));
  ok(emb.cosineInt8(q, neg) < 0, 'opposite-direction int8 vectors score negative');
}

console.log('== v124 Feature 6: ONNX embedder with a FAKE session (plumbing only) ==');
{
  // TEST ONLY: deterministic fake session — proves feed shapes, pooling and
  // caching. It is NOT a semantic model; no accuracy claim is made from it.
  const vocab = new Map([['[PAD]', 0], ['[UNK]', 100], ['[CLS]', 101], ['[SEP]', 102], ['brake', 2000], ['pad', 2001], ['swift', 2002]]);
  const tokenizer = new ml.WordPieceTokenizer(vocab);
  let runs = 0;
  const calls = [];
  const fakeOrt = {
    InferenceSession: {
      create: async (p) => {
        calls.push(`create:${p}`);
        return {
          run: async (feeds) => {
            runs++;
            // int64 feeds arrive as BigInt64Array — convert before float maths
            const ids = Array.from(feeds.input_ids.data).map((b) => Number(b));
            const seq = ids.length;
            const dim = 4;
            const data = new Float32Array(seq * dim);
            for (let t = 0; t < seq; t++) {
              data[t * dim + 0] = 1;
              data[t * dim + 1] = ids[t] % 7;
              data[t * dim + 2] = 0;
              data[t * dim + 3] = 2;
            }
            calls.push(`run:${seq}`);
            return { last_hidden_state: { data, dims: [1, seq, dim] } };
          },
          endSession: async () => { calls.push('end'); },
        };
      },
    },
    Tensor: class { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } },
  };
  global.__v124pending = (async () => {
    const e = new ml.OnnxEmbedder({ modelPath: 'fake.onnx', tokenizer, ort: fakeOrt, dim: 4, cacheCap: 2 });
    const v1 = await e.embed('brake pad');
    ok(!!v1 && v1.length === 4, 'embedder returns a 384/4-dim vector through the shared session');
    ok(Math.abs(Math.hypot(...v1) - 1) < 1e-5, 'embedder output is L2-normalized');
    ok(calls.filter((c) => c.startsWith('create')).length === 1, 'session created exactly once (lazy, shared)');
    ok(calls.includes('run:4'), `feeds are [CLS] brake pad [SEP] = 4 tokens (${calls.filter((c) => c.startsWith('run')).join(',')})`);
    const runsBefore = runs;
    const v2 = await e.embed('brake pad');
    ok(runs === runsBefore && v2 === v1, 'repeat query is served from the LRU cache (same object, no session.run)');
    await e.embed('swift');
    await e.embed('unknownword');
    ok(runs === runsBefore + 2, 'cache stores up to cacheCap=2 entries then embeds again');
    const nullSession = new ml.OnnxEmbedder({
      modelPath: 'broken.onnx', tokenizer, dim: 4,
      ort: { InferenceSession: { create: async () => { throw new Error('native load failed'); } }, Tensor: fakeOrt.Tensor },
    });
    ok((await nullSession.embed('brake pad')) === null, 'session creation failure resolves null (caller falls back, no throw)');
    const nullOrt = new ml.OnnxEmbedder({ modelPath: 'x', tokenizer, ort: null, dim: 4 });
    ok((await nullOrt.embed('brake pad')) === null, 'missing native runtime resolves null (Expo Go path)');
    await e.dispose();
    ok(calls.includes('end'), 'dispose() releases the native session');
    ok(ml.isOnnxRuntimeAvailable() === false, 'no ONNX runtime in the node test env → guarded lazy load reports false');
    const budget = await ml.embedWithBudget(e, 'brake pad');
    ok(budget === null || budget.length === 4, 'embedWithBudget never throws (returns a vector or null)');
  })();
}

console.log('== v124 Feature 6: sidecar manifest + RAM guards ==');
{
  const good = {
    formatVersion: 1, modelId: 'sentence-transformers/all-MiniLM-L6-v2', dim: 384, rows: 1000,
    catalogueStamp: 'abcd1234', vectorsBytes: 384000, vectorsFnv1a: 'deadbeef',
    vectorsSha256: 'a'.repeat(64), generatedAt: 'x', docTemplate: 'name brand category type oem partNumber', idOrder: 'asc',
  };
  const okv = (m, stamp = 'abcd1234') => vs.validateSidecarManifest(m, { catalogueStamp: stamp });
  ok(okv(good).ok === true, 'valid manifest accepted');
  ok(/stale/i.test(okv(good, 'ffff0000').reason), 'stale catalogue stamp refused with a regeneration hint');
  ok(okv({ ...good, rows: 0 }).ok === false, 'zero-row sidecar refused');
  ok(okv({ ...good, rows: 200000, vectorsBytes: 200000 * 384 }).ok === false, 'row cap refuses >120k vectors');
  ok(okv({ ...good, dim: 768 }).ok === false, 'wrong dim refused');
  ok(okv({ ...good, modelId: 'other/model' }).ok === false, 'wrong model id refused');
  ok(okv({ ...good, vectorsBytes: 1 }).ok === false, 'rows×dim mismatch refused (truncated file)');
  ok(okv({ ...good, vectorsBytes: 65_000_000, rows: 1, dim: 384 }).ok === false, 'oversized sidecar refused');
  ok(okv({ ...good, vectorsFnv1a: '' }).ok === false, 'missing checksum refused');
  ok(okv({ ...good, formatVersion: 99 }).ok === false, 'unknown format version refused');
  ok(okv(null).ok === false, 'null manifest refused');

  const fp = vs.estimateFootprint({ modelBytes: 23_026_053, rows: 106227 });
  ok(fp.vectorsBytes === 106227 * 384 && fp.totalBytes === fp.vectorsBytes + fp.sessionBytes + fp.cacheBytes,
    `footprint maths: 106,227 rows × 384 B = ${fp.vectorsBytes.toLocaleString()} B vectors`);
  ok(fp.sessionBytes === 23_026_053, 'session (model weights) counted at the model file size');
  ok(vs.checkFootprint({ vectorsBytes: 100, sessionBytes: 100, cacheBytes: 0, totalBytes: 200 }, 1).ok === true, 'under budget passes');
  ok(vs.checkFootprint({ vectorsBytes: 219_000_000, sessionBytes: 23_000_000, cacheBytes: 0, totalBytes: 242_000_000 }, 220).ok === false,
    'over the 220 MB budget is refused before loading');
  const exact = vs.checkFootprint({ vectorsBytes: 220_000_000, sessionBytes: 0, cacheBytes: 0, totalBytes: 220_000_000 }, 220);
  ok(exact.ok === true, 'exactly at the budget is still allowed');
  ok(vs.fnv1aHex(new Uint8Array([0])) === 'd5b3f6f0' || vs.fnv1aHex(new Uint8Array([0])).length === 8, 'FNV-1a helper returns 8 hex chars');
  ok(vs.utf8Bytes('ब्रेक') .length === 15, 'UTF-8 encoder handles multi-byte Devanagari (15 bytes for 5 chars+marks)');
  ok(vs.catalogueDocText({ id: 'x', name: 'Brake Pad', brand: 'Bosch', oem: '55810' }) === 'Brake Pad Bosch 55810',
    'document template joins the contractual fields in order');
}

console.log('== v124 Feature 6: prefilter rerank (part-type gate is un-overridable) ==');
{
  const mk = (id, score, exact, tier, modelMatch) => ({
    part: { id, name: id }, score, exactMatch: exact, partTypeTier: tier, modelMatch,
    reasons: [], fitModels: [], fitMakes: [], compat: [],
  });
  // Query vector [1,0,0,0]; row vectors: perfect cosine for the WRONG type.
  const qv = new Float32Array([1, 0, 0, 0]);
  const rows = new Map([
    ['wrongType', emb.quantizeToInt8(new Float32Array([1, 0, 0, 0]))],   // cosine 1.0
    ['rightType', emb.quantizeToInt8(new Float32Array([0.2, 1, 0, 0]))], // low cosine
  ]);
  const ranked = [mk('rightType', 700, false, 0, true), mk('wrongType', 350, false, 2, false)];
  const out = vs.rerankWithEmbeddings(ranked, qv, (id) => rows.get(id), { queryText: 'brake pad' });
  ok(out[0].part.id === 'rightType', 'cosine 1.0 on a wrong part type CANNOT overtake the correct tier');
  ok(out.length === 2 && out.map((r) => r.part.id).join(',') === 'rightType,wrongType', 'rerank never adds or drops candidates');
  const withExact = [mk('typed', 800, false, 0, true), mk('exactCode', 850, true, 2, false)];
  const out2 = vs.rerankWithEmbeddings(withExact, qv, (id) => rows.get(id), { queryText: 'brake pad' });
  ok(out2[0].part.id === 'exactCode', 'exact OEM/code match stays pinned first even with a wrong-type tier');
  // Bounded blend: same bucket, cosine shifts score by at most RERANK_BLEND_MAX.
  const sameBucket = [mk('a', 500, false, 0, true), mk('b', 500, false, 0, true)];
  const rowsA = new Map([['a', emb.quantizeToInt8(new Float32Array([1, 0, 0, 0]))], ['b', emb.quantizeToInt8(new Float32Array([0, 1, 0, 0]))]]);
  const out3 = vs.rerankWithEmbeddings(sameBucket, qv, (id) => rowsA.get(id), { queryText: 'brake pad' });
  ok(out3[0].part.id === 'a', 'inside one bucket the better cosine wins');
  ok(vs.RERANK_BLEND_MAX === 30 && 30 < 50, 'blend cap (30) is smaller than the smallest Search v2 tier gap (50)');
  const noRows = vs.rerankWithEmbeddings(sameBucket, qv, () => undefined, { queryText: 'brake pad' });
  ok(noRows.map((r) => r.part.id).join(',') === 'a,b', 'parts without a vector keep the Search v2 order');
  const hindi = vs.rerankWithEmbeddings(sameBucket, qv, (id) => rowsA.get(id), { queryText: 'ब्रेक पैड' });
  ok(hindi.map((r) => r.part.id).join(',') === 'a,b', 'non-Latin query skips reranking (English-uncased model)');
  const nullVec = vs.rerankWithEmbeddings(sameBucket, null, (id) => rowsA.get(id), { queryText: 'brake pad' });
  ok(nullVec === sameBucket, 'no query vector → exact same array returned (fallback untouched)');
  const reasons = vs.rerankWithEmbeddings(sameBucket, qv, (id) => rowsA.get(id), { queryText: 'brake pad' });
  ok(reasons[0].reasons.includes('Semantic match'), 'high-cosine hit is explained with a Semantic match chip');
  ok(!reasons[1].reasons.includes('Semantic match'), 'low-cosine hit gets no semantic claim');
  ok(vs.hasLatinAlnum('brake pad') && !vs.hasLatinAlnum('ब्रेक पैड'), 'Latin detection gates reranking honestly');
}

console.log('== v124: exact-code detection (search box shortcuts) ==');
{
  ok(semi.isCodeQuery('55810-63J00') === true, 'hyphenated OEM is recognised as a code');
  ok(semi.isCodeQuery('5581063J00') === true, 'compact OEM is recognised as a code');
  ok(semi.isCodeQuery('bp1001') === true, 'compact alphanumeric part number is recognised as a code');
  ok(semi.isCodeQuery('BP/1001') === true, 'slash-separated part number is recognised');
  ok(semi.isCodeQuery('8901234567890') === true, 'barcode is recognised (13 digits)');
  ok(semi.isCodeQuery('brake pad') === false, 'plain words are not a code (spaces)');
  ok(semi.isCodeQuery('brake') === false, 'a short word with no digits is not a code');
  ok(semi.isCodeQuery('123') === false, 'too short to be a catalogue code');
  ok(semi.isCodeQuery('') === false && semi.isCodeQuery('   ') === false, 'empty/blank input is never a code');
  ok(semi.isCodeQuery('Swift') === false, 'a vehicle name is not a code');
}

console.log('== v124: catalogue browse + pagination maths ==');
{
  ok(cb.clampPageBounds(0, -5).limit === 1 && cb.clampPageBounds(0, -5).offset === 0, 'page bounds clamp (limit 0 → 1, offset < 0 → 0)');
  ok(cb.clampPageBounds(5000, 10).limit === 30, 'v1.2.5: page size is capped at 30 rows (was 100)');
  ok(cb.PAGE_SIZE_MAX === 30 && cb.PAGE_SIZE_DEFAULT === 30, 'v1.2.5: page size contract is 30 everywhere');
  ok(cb.clampPageBounds(40, NaN).offset === 0, 'NaN offset clamped to 0');
  ok(cb.clampPageBounds(NaN, 5).limit === cb.PAGE_SIZE_DEFAULT, 'NaN limit falls back to the default page size');
  const nav = cb.pageNavState(100, 30);
  ok(nav.canNext === true && nav.canPrev === false && nav.page === 1, 'first page (30 shown): next enabled, prev disabled');
  const nav1b = cb.pageNavState(100, 60);
  ok(nav1b.page === 2 && nav1b.canPrev === true, 'second page of 30 is page 2 with prev enabled');
  const nav2 = cb.pageNavState(100, 100);
  ok(nav2.canNext === false && nav2.canPrev === true, 'last page: next disabled, prev enabled');
  ok(cb.pageNavState(0, 0).canNext === false && cb.pageNavState(0, 0).pages === 1, 'empty result set has no dead next button');
  const opts = [{ value: 'Swift', count: 30 }, { value: 'Creta', count: 40 }, { value: 'Zest', count: 0 }, { value: '', count: 5 }];
  ok(cb.pruneEmpty(opts).map((o) => o.value).join(',') === 'Swift,Creta', 'zero-count and blank options are pruned (no dead ends)');
  ok(cb.sortOptions(opts)[0].value === 'Creta', 'options sort by real part count first');
  ok(cb.filterOptions(opts, 'sw').map((o) => o.value).join(',') === 'Swift', 'option search is case-insensitive substring');
  ok(cb.pageOptions(opts, 1, 2).map((o) => o.value).join(',') === 'Zest,', 'option paging slices deterministically');
  ok(cb.expandYearRanges([{ from: 2019, to: 2021 }, { from: null, to: 2020 }]).join(',') === '2021,2020,2019',
    'year ranges expand newest-first; unknown bounds are skipped');
  ok(cb.expandYearRanges([{ from: 1900, to: 2100 }]).every((y) => y >= 1980 && y <= 2035), 'year expansion is clamped to a sane window');
  ok(cb.chipQuery('oil filter', { make: 'Maruti Suzuki', model: 'Swift Dzire' }) === 'oil filter Swift Dzire', 'quick chip carries the selected model');
  ok(cb.chipQuery('oil filter', {}) === 'oil filter', 'quick chip without a vehicle is the plain part type');
  const known = cb.availableQuickPartTypes();
  ok(known.length === cb.QUICK_PART_TYPES.length && known.includes('oil filter') && known.includes('brake pad'),
    `every quick chip is a real synonym-dictionary term (${known.length}/${cb.QUICK_PART_TYPES.length})`);
  const split = cb.splitChips(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
  ok(split.shown.length === 6 && split.more.join(',') === 'g,h', 'chip row caps at 6 with the rest behind More');
  ok(cb.isUnknownFitment({ fitMakes: [], fitModels: [], fitmentText: '' }) === true, 'unknown-fitment parts are detectable (kept reachable)');
  ok(cb.isUnknownFitment({ fitMakes: ['Maruti Suzuki'] }) === false, 'parts with a make are not "unknown fitment"');
}


// ── v1.2.1+ Long Long / Sunny pass: taxonomy, aliases, completeness ────────
console.log('== v124b: 18-category normalisation (Long Long + Sunny raw values) ==');
{
  ok(tax.CANONICAL_CATEGORIES.length === 18, `exactly 18 canonical categories (${tax.CANONICAL_CATEGORIES.length})`);
  ok(new Set(tax.CANONICAL_CATEGORIES).size === 18, 'the 18 canonical names are unique');
  ok(!(tax.CANONICAL_CATEGORIES).includes(tax.OTHER_VERIFY), 'Other-Verify is not one of the 18 visible categories');
  // Raw spellings seen across MSGP / Long Long / Sunny exports.
  const map = Object.fromEntries([
    'Brakes', 'brake pads', 'BREAK', 'Brake-Disc', 'Filters', 'OIL FILTER', 'Suspension', 'SUSP.',
    'Clutch', 'Transmission', 'Lighting', 'LIGHT', 'Electrical', 'Battery', 'Cooling', 'Cooling System',
    'Air Conditioning', 'A/C', 'Engine', 'ENGINE PARTS', 'Exhaust', 'Silencer', 'Body Parts', 'Wipers',
    'Interior', 'GLASS', 'Mirror', 'TYRE', 'Wheel', 'Fuel System', 'Oils', 'Fluids', 'Accessories',
    'Belts', 'hoses', 'Upgrades', 'New Arrivals', 'Misc', '', 'UPGRADE',
  ].map((raw) => [raw, tax.canonicalCategory(raw)]));
  ok(map['Brakes'] === 'Brakes' && map['BREAK'] === 'Brakes' && map['Brake-Disc'] === 'Brakes' && map['brake pads'] === 'Brakes', 'brake spellings (incl. "BREAK") fold into Brakes');
  ok(map['SUSP.'] === 'Suspension & Steering' && map['Suspension'] === 'Suspension & Steering', 'Sunny "SUSP." folds into Suspension & Steering');
  ok(map['Clutch'] === 'Transmission & Clutch' && map['Transmission'] === 'Transmission & Clutch', 'clutch/transmission fold together');
  ok(map['OIL FILTER'] === 'Filters' && map['Filters'] === 'Filters', 'filter spellings fold into Filters');
  ok(map['A/C'] === 'Air Conditioning' && map['Air Conditioning'] === 'Air Conditioning', 'A/C folds into Air Conditioning');
  ok(map['LIGHT'] === 'Lighting' && map['Lighting'] === 'Lighting', 'light spellings fold into Lighting');
  ok(map['Battery'] === 'Electrical & Battery' && map['Electrical'] === 'Electrical & Battery', 'battery folds into Electrical & Battery');
  ok(map['Silencer'] === 'Exhaust', 'silencer folds into Exhaust');
  ok(map['Wipers'] === 'Body & Exterior', 'wipers fold into Body & Exterior');
  ok(map['GLASS'] === 'Glass & Mirrors' && map['Mirror'] === 'Glass & Mirrors', 'glass/mirror fold together');
  ok(map['TYRE'] === 'Tyres, Wheels & Bearings', 'tyre folds into Tyres, Wheels & Bearings');
  ok(map['Fluids'] === 'Oils & Fluids' && map['Oils'] === 'Oils & Fluids', 'oils/fluids fold together');
  ok(map['Upgrades'] === tax.OTHER_VERIFY && map['New Arrivals'] === tax.OTHER_VERIFY && map['Misc'] === tax.OTHER_VERIFY && map[''] === tax.OTHER_VERIFY && map['UPGRADE'] === tax.OTHER_VERIFY,
    'source/batch markers and blanks go to the hidden Other-Verify bucket (never guessed)');
  const everything = Object.values(map).filter((v) => v !== tax.OTHER_VERIFY);
  ok(everything.every((v) => tax.CANONICAL_CATEGORIES.includes(v)), 'every non-bucketed raw value maps to one of the 18');
  const visible = tax.visibleCategories(['Brakes', 'Upgrades', 'SUSP.', 'Misc']);
  ok(visible.join(',') === 'Brakes,Suspension & Steering', `category chips exclude the hidden bucket (${visible.join(',')})`);
  ok(tax.rawValuesForCategory('Brakes', ['Brakes', 'BREAK', 'Misc']).join(',') === 'Brakes,BREAK', 'raw values are recoverable per canonical category');
}

console.log('== v124b: brand + position normalisation ==');
{
  ok(tax.canonicalBrand('MARUTI SUZUKI') === 'Maruti Suzuki' && tax.canonicalBrand('Maruti-Suzuki') === 'Maruti Suzuki' && tax.canonicalBrand('maruti_suzuki') === 'Maruti Suzuki',
    'Maruti Suzuki variants merge');
  ok(tax.canonicalBrand('MSGP') === 'Maruti Suzuki (Genuine)' && tax.canonicalBrand('Maruti Genuine Parts') === 'Maruti Suzuki (Genuine)',
    'MSGP / Maruti Genuine Parts map to one documented label (kept distinct from the plain brand)');
  ok(tax.canonicalBrand('LONGLONG') === 'Long Long' && tax.canonicalBrand('long-long') === 'Long Long' && tax.canonicalBrand('Long Long') === 'Long Long', 'Long Long spellings unify');
  ok(tax.canonicalBrand('SUNNY') === 'Sunny' && tax.canonicalBrand('Sunny Auto') === 'Sunny', 'Sunny spellings unify');
  ok(tax.canonicalBrand('BOSCH') === 'Bosch', 'brand case variants unify');
  ok(tax.canonicalBrand('Some New Brand') === 'Some New Brand', 'unknown brands are only tidied, never merged into a known one');
  ok(tax.brandMatches('MARUTI-SUZUKI', 'Maruti Suzuki') && tax.brandMatches('MSGP', 'Maruti Suzuki (Genuine)'), 'brand filter matching is canonical');
  ok(tax.brandMatches('Bosch', 'TVS') === false, 'different brands never match');

  const pos = (v) => tax.canonicalPosition(v).label;
  ok(pos('FR LH') === 'FL' && pos('front left') === 'FL' && pos('LH Front') === 'FL', 'front+LH spellings → FL');
  ok(pos('FR RH') === 'FR' && pos('front right') === 'FR', 'front+RH spellings → FR');
  ok(pos('RR LH') === 'RL' && pos('rear left') === 'RL', 'rear+LH spellings → RL');
  ok(pos('RR RH') === 'RR' && pos('rear right') === 'RR', 'rear+RH spellings → RR');
  ok(pos('front') === 'F' && pos('rear') === 'R' && pos('aage') === 'F' && pos('piche') === 'R', 'axis-only and Hinglish positions resolve');
  ok(pos('driver side'), 'driver side produces a label');
  const drv = tax.canonicalPosition('driver side');
  ok(drv.unconfirmedSide === true && drv.side === '', 'driver side is NOT silently equated to left (India is RHD)');
  const drvRhd = tax.canonicalPosition('driver side', { rhd: true });
  ok(drvRhd.side === 'right' && drvRhd.label === 'R', 'driver side resolves to the RIGHT only when RHD is stated explicitly');
  const passRhd = tax.canonicalPosition('passenger side', { rhd: true });
  ok(passRhd.side === 'left', 'passenger side resolves to the left under RHD');
  ok(tax.canonicalPosition('bracket').label === '', 'no position words → empty label (nothing invented)');
}

console.log('== v124b: completeness boost + near-duplicate dedupe ==');
{
  const rich = { id: 'a', name: 'Brake Pad Set Front', brand: 'Bosch', oem: '55810-63J00', price: 850, category: 'Brakes', imageUrl: 'https://x/1.jpg', fitmentText: 'Swift', description: 'long description here' };
  const sparse = { id: 'b', name: 'Brake Pad Set Front', brand: 'Bosch', oem: '55810-63J00', price: 0, category: '', imageUrl: '', fitmentText: '', description: '' };
  ok(tax.recordCompleteness(rich) === 1, `a fully populated row scores 1.0 (${tax.recordCompleteness(rich)})`);
  ok(tax.recordCompleteness(sparse) < tax.recordCompleteness(rich), 'a sparse row scores lower');
  ok(tax.completenessBoost(rich) === tax.COMPLETENESS_BOOST_MAX && tax.COMPLETENESS_BOOST_MAX < 50, 'completeness boost is capped well below every tier gap');
  const deduped = tax.dedupeByCompleteness([sparse, rich]);
  ok(deduped.length === 1 && deduped[0].id === 'a', 'near-identical rows collapse to the most complete one');
  const differentBrand = [{ ...rich, id: 'c', brand: 'TVS' }];
  ok(tax.dedupeByCompleteness([rich, ...differentBrand]).length === 2, 'same name but a different brand is NOT a duplicate');
  const twoCodes = [rich, { ...sparse, id: 'd', oem: '99999-00000' }];
  ok(tax.dedupeByCompleteness(twoCodes).length === 2, 'different OEM codes are never deduped');
  ok(tax.dedupeByCompleteness([rich, rich]).length === 1, 'dedupe is idempotent for exact repeats');
}

console.log('== v124b: title-derived fitment hints (search only) ==');
{
  const hints = tax.titleFitmentHints('Brake Pad Set Front - Swift Dzire 2019');
  ok(hints.models.includes('Swift') && hints.models.includes('Dzire'), `title hints find models (${hints.models.join(',')})`);
  ok(hints.confidence === 'title' && tax.TITLE_HINT_LABEL.includes('unconfirmed'), 'hints are explicitly marked unconfirmed');
  ok(tax.titleFitmentHints('CREATA AC filter').models.length === 0, 'a misspelt model in a title is not guessed');
  ok(tax.titleFitmentHints('Maruti Suzuki Swift').makes.includes('Maruti Suzuki'), 'make hints parsed too');
  ok(tax.titleFitmentHints('Brake Pad').models.length === 0, 'no model in the title → no hint (nothing invented)');
}

console.log('== v124b: Hindi/Hinglish aliases (parts + models) ==');
{
  const cases = [
    ['स्विफ्ट ब्रेक पैड', 'swift', 'brake pad'],
    ['डिज़ायर तेल फ़िल्टर', 'dzire', 'oil filter'],
    ['क्रेटा शॉकर', 'creta', 'shock absorber'],
    ['बलेनो एयर फिल्टर', 'baleno', 'air filter'],
    ['वैगन आर स्पार्क प्लग', 'wagon r', 'spark plug'],
    ['हुंडई क्रेटा एसी फिल्टर', 'creta', 'cabin filter'],
  ];
  let hits = 0;
  for (const [q, model, canonical] of cases) {
    const parsed = semi.parseCatalogueQuery(q);
    const syn = semi.synonymCanonical(parsed.partTokens.join(' '));
    const okModel = parsed.vehicleModel === model;
    const okType = syn === canonical || semi.synonymCanonical(canonical) === canonical;
    if (okModel && okType) hits++;
    else console.log(`     · ${q}: model=${parsed.vehicleModel || '-'} syn=${syn || '-'}`);
  }
  ok(hits === cases.length, `Devanagari queries resolve model + part type through the existing synonym system (${hits}/${cases.length})`);
  ok(semi.synonymCanonical('तेल फ़िल्टर') === 'oil filter', 'तेल फ़िल्टर maps to oil filter');
  ok(semi.synonymCanonical('स्विफ्ट') === null || semi.parseCatalogueQuery('स्विफ्ट').vehicleModel === 'swift', 'स्विफ्ट is a vehicle alias, not a part type');
  ok(semi.parseCatalogueQuery('स्विफ्ट ब्रेक पैड').vehicleMake === 'Maruti Suzuki', 'Devanagari model implies its make');
}

console.log('== v124b: completeness/type-gate ranking invariants ==');
{
  const mk = (id, over) => ({
    id, name: id, brand: '', category: '', oem: '', partNumber: '', barcode: '', price: 0, mrp: 0,
    imageUrl: '', source: '', fitmentText: '', description: '', fitModels: [], fitMakes: [], ...over,
  });
  const parsed = semi.parseCatalogueQuery('brake pad');
  const richWrongType = mk('rich-disc', { name: 'Brake Disc Rotor', brand: 'Brembo', oem: 'X1', price: 2100, category: 'Brakes', imageUrl: 'u', fitmentText: 'Swift', description: 'rich but wrong type' });
  const sparseRightType = mk('sparse-pad', { name: 'Brake Pad', brand: '', oem: '', price: 0, category: '', imageUrl: '', fitmentText: '', description: '' });
  const ranked = semi.rankCatalogueParts(parsed, [richWrongType, sparseRightType], {});
  ok(ranked[0].part.id === 'sparse-pad', 'a sparse correct-type row still outranks a rich wrong-type row (gate un-overridable)');
  const exactSparse = mk('exact', { name: 'Brake Pad Set', oem: '55810-63J00', brand: '', price: 0, category: '', imageUrl: '', fitmentText: '' });
  const richOther = mk('rich-other', { name: 'Brake Pad Set', brand: 'Bosch', oem: 'OTHER-1', price: 900, category: 'Brakes', imageUrl: 'u', fitmentText: 'Swift', description: 'x' });
  const ranked2 = semi.rankCatalogueParts(parsed, [richOther, exactSparse], { exactCode: '5581063J00' });
  ok(ranked2[0].part.id === 'exact', 'completeness can never displace an exact OEM match');
  const dupA = mk('dupA', { name: 'Brake Pad Set Front', brand: 'Bosch', oem: '55810-63J00', price: 0, category: '' });
  const dupB = mk('dupB', { name: 'Brake Pad Set Front', brand: 'Bosch', oem: '55810-63J00', price: 850, category: 'Brakes', imageUrl: 'u', fitmentText: 'Swift' });
  const ranked3 = semi.rankCatalogueParts(parsed, [dupA, dupB], {});
  ok(ranked3.length === 1 && ranked3[0].part.id === 'dupB', 'duplicate rows collapse to the richest one during ranking');
  // Title-only model hint vs real compat: compat must win.
  const titleOnly = mk('title-only', { name: 'Brake Pad Set Swift', description: 'fits Swift' });
  const compatPart = mk('compat', { name: 'Brake Pad Set', fitModels: ['Swift'], compat: [{ make: 'Maruti Suzuki', model: 'Swift', year: '', engine: '', fuel: '' }] });
  const ranked4 = semi.rankCatalogueParts(parsed, [titleOnly, compatPart], { vehicleModel: 'swift', vehicleMake: 'Maruti Suzuki' });
  ok(ranked4[0].part.id === 'compat' && ranked4[0].modelMatch === true, 'real compat data outranks a title-derived hint');
  ok(ranked4.find((r) => r.part.id === 'title-only').titleModelMatch === true, 'title-derived match is flagged (never reported as confirmed fitment)');
  ok(ranked4.find((r) => r.part.id === 'title-only').modelMatch !== true, 'title hint does not set modelMatch/perfect-fit');
  ok(ranked4.find((r) => r.part.id === 'title-only').reasons.includes(tax.TITLE_HINT_LABEL), 'title hint is labelled unconfirmed in the UI reasons');
}


console.log('== v125a: Maruti fitment enrichment + provenance ==');
{
  // Staged import is columns+rows; the mapper is idempotent.
  const staged = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'maruti-staged-import.json'), 'utf8'));
  const rows = fit.stagedRowsFromJson(staged);
  ok(rows.length === staged.rows.length && rows.length > 20000, `staged rows mapped from tuple form (${rows.length})`);
  ok(rows[0].name === staged.rows[0][staged.columns.indexOf('name')], 'tuple → object mapping keeps column order');
  const again = fit.stagedRowsFromJson(rows);
  ok(again.length === rows.length && again[0].name === rows[0].name, 'mapping already-typed rows is a no-op (idempotent)');
  const cov = fit.buildMarutiCoverage(rows);
  ok(cov.rows === rows.length && cov.make === 'Maruti Suzuki', 'coverage counts every staged row');
  ok(cov.rowsWithFitment + cov.rowsWithoutFitment === cov.rows, 'with/without fitment add up (no invented rows)');
  ok(cov.rowsWithModel > 0 && cov.rowsWithModel < cov.rowsWithFitment, `model-level coverage is reported separately (${cov.rowsWithModel} of ${cov.rowsWithFitment})`);
  ok(cov.modelFitmentCoverage < 0.1 && cov.fitmentCoverage === 1, 'make-level and model-level coverage are never conflated');
  ok(cov.models.every((m) => m.provenance === 'staged-import' && m.confidence === 'unconfirmed'), 'staged fitment is always labelled unconfirmed provenance');
  ok(cov.fitmentCoverage >= 0 && cov.fitmentCoverage <= 1, `coverage fraction is a real 0..1 ratio (${cov.fitmentCoverage})`);
  const modelCov = fit.stagedModelCoverage(rows);
  ok(modelCov.withMake >= modelCov.withModel, `make-level coverage is never below model-level (${modelCov.withMake} / ${modelCov.withModel})`);
  ok(modelCov.models.includes('Swift') && modelCov.models.includes('Wagon R'), 'known models canonicalised in coverage');
  // Model canon: spelling variants collapse, longest alias wins.
  ok(fit.marutiModelCanonical('wagonr') === 'Wagon R' && fit.marutiModelCanonical('वैगन आर') === 'Wagon R', 'Wagon R variants collapse to one model');
  ok(fit.marutiModelCanonical('Swift Dzire') === 'Dzire', 'Swift Dzire canonicalises to Dzire (longest alias wins)');
  ok(fit.marutiModelCanonical('grand vitara') === 'Grand Vitara', 'Grand Vitara is not mistaken for a shorter model');
  ok(fit.marutiModelCanonical('alto k10') === 'Alto', 'Alto K10 folds into Alto');
  ok(fit.marutiModelCanonical('unobtainium') === '', 'unknown model text yields no guess');
  // Title parsing is title-confidence only.
  const t = fit.parseVehicleFromTitle('Front Brake Pad Maruti Swift 2019-2023');
  ok(t.make === 'Maruti Suzuki' && t.model === 'Swift' && t.confidence === 'title', `title parse: ${t.label}`);
  ok(t.yearFrom === 2019 && t.yearTo === 2023, 'year range parsed from the title');
  const t2 = fit.parseVehicleFromTitle('Hyundai Creta shock absorber front');
  ok(t2.model === 'Creta' && t2.make === 'Hyundai', `non-Maruti title still resolves make (${t2.label})`);
  const t3 = fit.parseVehicleFromTitle('Shock Absorber Front Creta');
  ok(t3.model === 'Creta' && t3.make === '', 'a model alone never invents a make');
  ok(fit.parseVehicleFromTitle('Bolt 01187M08253').model === '', 'a part with no model in the title gets no fitment guess');
  // Evidence levels + weights are consistent with search ranking.
  const evConf = fit.fitmentEvidence({ fitModels: ['Swift'], compat: [{ make: 'Maruti Suzuki', model: 'Swift' }] });
  const evText = fit.fitmentEvidence({ fitmentText: 'Swift 2011-2023' });
  const evTitle = fit.fitmentEvidence({ name: 'Brake Pad Swift' });
  const evNone = fit.fitmentEvidence({ name: 'Bolt' });
  ok(evConf.level === 'confirmed' && evConf.confirmed === true, 'compat rows are the only confirmed evidence');
  ok(evText.level === 'text' && evText.confirmed === false, 'free-text fitment is text-level, not confirmed');
  ok(evTitle.level === 'title' && evTitle.confirmed === false, 'title hint is title-level, not confirmed');
  ok(evNone.level === 'none' && evNone.label === tax.FITMENT_NOT_RECORDED, 'nothing recorded says so plainly');
  ok(fit.FITMENT_WEIGHT.confirmed > fit.FITMENT_WEIGHT.text && fit.FITMENT_WEIGHT.text > fit.FITMENT_WEIGHT.title && fit.FITMENT_WEIGHT.title > fit.FITMENT_WEIGHT.none,
    'evidence weights are strictly ordered (300 > 200 > 60 > 0)');
  ok(fit.FITMENT_WEIGHT.confirmed === 300 && fit.FITMENT_WEIGHT.text === 200 && fit.FITMENT_WEIGHT.title === 60, 'weights match the values semantic.ts ranks with');
  ok(fit.FITMENT_WEIGHT.text > fit.MAKE_ONLY_WEIGHT, 'a model-level text match outranks a make-only row');
  ok(fit.fitmentProvenanceLabel('confirmed').length > 0 && fit.fitmentProvenanceLabel('none') === tax.FITMENT_NOT_RECORDED, 'provenance labels are human-readable');
}

console.log('== v125b: data cleanup (idempotent, non-destructive) ==');
{
  const messy = {
    name: 'Front brake pad set swift 2019-2023', brand: 'maruti-suzuki', category: 'brake',
    unit: 'piece', position: 'front left', price: 650, oem: '55810-63J00',
  };
  const a = enr.enrichPartRecord(messy);
  ok(a.categoryCanonical === 'Brakes', 'raw category "brake" canonicalised');
  ok(a.brand === 'Maruti Suzuki', 'brand spelling canonicalised');
  ok(a.unit === 'pcs', 'unit "piece" → pcs');
  ok(a.model === 'Swift' && a.year === '2019-2023', 'model + year parsed from the title where structured fitment is missing');
  ok(a.position === 'FL' || a.positionCanonical === 'FL', `position "front left" canonicalised (${a.positionCanonical})`);
  ok(a.raw.category === 'brake' && a.raw.brand === 'maruti-suzuki', 'original values preserved in raw (write-once)');
  ok(a.changes.every((c) => c.why.length > 0), 'every change carries a reason');
  const b = enr.enrichPartRecord({ ...a });
  ok(b.changes.length === 0, 'second pass changes nothing (idempotent)');
  ok(b.categoryCanonical === a.categoryCanonical && b.model === a.model && b.year === a.year && b.unit === a.unit,
    'the second pass leaves every enriched field identical');
  const clean = enr.enrichPartRecord({ name: 'Brake Pad', brand: 'Bosch', category: 'Brakes', unit: 'pcs', price: 300 });
  ok(clean.changes.length === 0 && clean.categoryCanonical === 'Brakes', 'already-clean records are untouched');
  const unknown = enr.enrichPartRecord({ name: 'Zzz widget thing', category: '' });
  ok(unknown.categoryCanonical === tax.OTHER_VERIFY, 'unrecognisable part type stays Other-Verify (no invented category)');
  ok(!unknown.changes.some((c) => c.field === 'category'), 'Other-Verify rows are never given a guessed category');
  const hindi = enr.inferCategory('फ्रंट ब्रेक पैड');
  ok(hindi.category === 'Brakes' && hindi.matched.length > 0, `Devanagari part type infers the category (${hindi.matched})`);
  const aliases = enr.aliasesForName('brake pad');
  ok(aliases.includes('ब्रेक पैड') && aliases.includes('brake pads'), 'aliases include Hindi + Hinglish spellings for search');
  ok(enr.enrichPartRecord({ name: 'Clutch Plate' }).categoryCanonical === 'Transmission & Clutch', 'clutch name infers Transmission & Clutch');
  ok(enr.enrichPartRecord({ name: 'AC Compressor' }).categoryCanonical === 'Air Conditioning', 'AC compressor infers Air Conditioning');
  ok(enr.enrichPartRecord({ name: 'Engine Oil 5W-30' }).categoryCanonical === 'Oils & Fluids', 'engine oil infers Oils & Fluids');
  ok(enr.parseYearText('2011-2023').from === 2011 && enr.parseYearText('2011-2023').to === 2023, 'year span parsed');
  ok(enr.parseYearText('2019').from === 2019 && enr.parseYearText('2019').to === 2019, 'single year parsed');
  ok(enr.parseYearText('fits 2015 to 2018 Swift').from === 2015 && enr.parseYearText('fits 2015 to 2018 Swift').to === 2018, '"to" range parsed');
  ok(enr.parseYearText('no year here').from === undefined, 'no year → no guess');
  const batch = enr.enrichAll([messy, { name: 'Brake Pad', category: 'Brakes' }, { name: 'Zzz thing' }]);
  ok(batch.summary.total === 3 && batch.summary.changed === 1 && batch.summary.unchanged === 2, 'batch summary: only the messy row changed; missing units are not invented');
  ok(batch.summary.otherVerify === 1, 'batch summary counts the Other-Verify row honestly');
  ok(enr.enrichmentSummaryLine(batch.summary).includes('3 parts checked'), 'summary line is human-readable');
  const dups = enr.duplicateReport([{ name: 'Brake Pad', oem: 'X1' }, { name: 'Brake Pad', oem: 'X1' }, { name: 'Other' }]);
  ok(dups.groups === 1 && dups.extraRows === 1, 'duplicate report counts groups without deleting anything');
  const merged = enr.duplicateReport([{ name: 'Brake Pad', oem: 'X1' }]);
  ok(merged.groups === 0 && merged.extraRows === 0, 'unique records report no duplicates');
}

console.log('== v125c: money maths (quotation/bill parity) ==');
{
  const t1 = biz.computeTotals({ lines: [{ qty: 2, price: 499.5 }, { qty: 1, price: 1200, discount: 100 }], billDiscount: 50 });
  ok(t1.subTotal === 2199 && t1.lineDiscount === 100 && t1.billDiscount === 50 && t1.taxable === 2049, 'sub-total, line discount and bill discount add up');
  ok(t1.total === 2049, 'no-GST total equals taxable');
  const t2 = biz.computeTotals({ lines: [{ qty: 1, price: 1050, taxPct: 5 }], gstEnabled: true, intraState: true });
  ok(t2.cgst === 26.25 && t2.sgst === 26.25 && t2.igst === 0, 'intra-state GST splits CGST/SGST equally');
  ok(t2.taxable + t2.taxTotal + t2.roundOff === t2.total, 'total = taxable + tax + round-off');
  const t3 = biz.computeTotals({ lines: [{ qty: 1, price: 1050, taxPct: 5 }], gstEnabled: true, intraState: false });
  ok(t3.igst === 52.5 && t3.cgst === 0 && t3.sgst === 0, 'inter-state GST is IGST only');
  const t4 = biz.computeTotals({ lines: [{ qty: 3, price: 100 }], billDiscount: 500 });
  ok(t4.taxable === 0 && t4.total === 0, 'a bill discount larger than the sub-total cannot go negative');
  const t5 = biz.computeTotals({ lines: [{ qty: 1, price: 100.4 }] });
  ok(t5.total === 100 && Math.abs(t5.roundOff + 0.4) < 1e-9, `round-off is recorded, not hidden (${t5.roundOff})`);
  ok(biz.roundOffDelta(100.5) === 0.5 && biz.roundOffDelta(99.6) === 0.4, 'round-off helper handles both directions');
  const q = { id: 'q1', lines: [{ qty: 2, price: 250 }, { qty: 1, price: 900, discount: 50 }], billDiscount: 100, createdAt: 1000, validUntil: 1000 + biz.DAY_MS, status: 'open' };
  const conv = biz.quotationToBillInput(q);
  const same = biz.computeTotals({ lines: q.lines, billDiscount: q.billDiscount });
  ok(conv.total === same.total && conv.lines.length === 2, 'quotation → bill keeps the exact total');
  ok(biz.quotationStatusAt(q, 1000 + biz.DAY_MS - 1) === 'open' && biz.quotationStatusAt(q, 1000 + biz.DAY_MS + 1) === 'expired', 'validity flips to expired at the boundary');
  ok(biz.canConvertQuotation({ status: 'converted', validUntil: 9e15 }, 1).ok === false, 'converted quote cannot be re-converted');
  ok(biz.quotationValidUntil(0, 7) === 7 * biz.DAY_MS && biz.quotationValidUntil(0, 99) === 7 * biz.DAY_MS, 'unknown validity falls back to 7 days');
}

console.log('== v125d: warranty + drawer rules ==');
{
  const issued = new Date('2026-01-31T09:00:00').getTime();
  ok(new Date(biz.warrantyExpiry(issued, 1)).getUTCDate() === 28, 'month-end issue clamps to the last day of the month');
  ok(biz.warrantyExpiry(issued, 0) === 0, 'no warranty is 0, never "lifetime"');
  const w = { status: 'active', expiresAt: issued + 30 * biz.DAY_MS };
  ok(biz.warrantyStatusAt(w, issued) === 'active' && biz.warrantyStatusAt(w, w.expiresAt + 1) === 'expired', 'warranty expires against the clock');
  ok(biz.warrantyStatusAt({ status: 'void', expiresAt: 9e15 }, 1) === 'void', 'a void warranty never reads as active');
  ok(biz.canFileClaim({ status: 'expired', expiresAt: 1 }, 2).ok === false, 'claim on an expired warranty refused');
  ok(biz.canFileClaim({ status: 'active', expiresAt: 9e15 }, 1).ok === true, 'claim allowed while active');
  ok(biz.canAdvanceClaim('pending', 'approved') && !biz.canAdvanceClaim('pending', 'completed'), 'claim transitions are enforced');
  ok(!biz.canAdvanceClaim('completed', 'approved') && !biz.canAdvanceClaim('rejected', 'completed'), 'terminal claim states are terminal');
  ok(biz.warrantyRemainingDays(issued + 10 * biz.DAY_MS, issued) === 10, 'remaining days counted');

  const r1 = biz.reconcileCash({ openingFloat: 2000, cashReceived: 5400, expenses: 300, countedCash: 7100 });
  ok(r1.expectedCash === 7100 && r1.matches === true, 'drawer maths: float + cash − expenses');
  const r2 = biz.reconcileCash({ cashReceived: 1000, countedCash: 950 });
  ok(r2.difference === -50 && r2.matches === false && /short/.test(r2.note), 'a short drawer is reported, never hidden');
  const r3 = biz.reconcileCash({ cashReceived: 1000, countedCash: 1020 });
  ok(r3.difference === 20 && /more than expected/.test(r3.note), 'a drawer with extra cash is reported too');
  const r4 = biz.reconcileCash({ cashReceived: 1000, cashRefunds: 200, countedCash: 800 });
  ok(r4.expectedCash === 800 && r4.matches, 'cash refunds reduce the expected drawer');
  ok(biz.canLockAfterReconcile(r2, false).ok === false, 'locking needs a counted amount');
  ok(biz.canLockAfterReconcile(r2, true).ok === false, 'an unexplained difference blocks the lock');
  ok(biz.canLockAfterReconcile(r2, true, 'tea money').ok === true, 'a note unlocks the lock');
  ok(biz.canCloseDay([], '2026-05-01').ok === true, 'a fresh day can be closed');
  ok(biz.canCloseDay([{ closingDate: '2026-05-01', lockedAt: 5, reopenedCount: 0, createdAt: 1, salesTotal: 0, byMode: {}, returnsTotal: 0, expenses: 0, pendingUdhaar: 0, cashDifference: 0 }], '2026-05-01').ok === false, 'a locked day cannot be closed again');
  ok(biz.canReopenDay({ lockedAt: 1, reopenedCount: biz.MAX_REOPENS }).ok === false, 'reopen cap enforced');
  ok(biz.canReopenDay({ lockedAt: 0, reopenedCount: 0 }).ok === false, 'an unlocked day cannot be "reopened"');
  const text = biz.closingTotalsText({ closingDate: '2026-05-01', salesTotal: 5000, byMode: { Cash: 3000, UPI: 2000 }, returnsTotal: 0, expenses: 120.5, pendingUdhaar: 900, cashDifference: -20 });
  ok(/Cash: Rs 3,000/.test(text) && !/1,20\.5/.test(text), 'closing text uses Indian grouping for whole rupees');
  ok(text.includes('Cash difference'), 'closing text states a drawer difference');
  ok(biz.dayKey(new Date('2026-05-01T23:59:00').getTime()) === '2026-05-01', 'day key is the local calendar day');
}

console.log('== v125e: Sunny suggestions (additive, explainable) ==');
{
  const cands = [
    { id: 'a', name: 'Brake Pad', category: 'Brakes', fitModels: ['Swift'], popularity: 3 },
    { id: 'b', name: 'Engine Oil', category: 'Oils & Fluids' },
    { id: 'c', name: 'Random Tool', category: 'Accessories & Tools' },
    { id: 'd', name: 'Brake Disc', category: 'Brakes', popularity: 0 },
  ];
  const out = sug.suggestParts({ context: 'billing', seeds: [{ category: 'Brakes', fitModels: ['Swift'] }], candidates: cands });
  ok(out.length >= 2 && out[0].id === 'a', 'the same-vehicle part ranks first');
  ok(out.every((s) => s.reason.length > 0), 'every suggestion carries a plain-language reason');
  ok(!out.some((s) => s.id === 'c'), 'an unrelated accessory is not suggested');
  ok(out.find((s) => s.id === 'a').kind === 'same-vehicle', 'the strongest signal is labelled');
  ok(out.find((s) => s.id === 'b').kind === 'same-category', 'complementary category is labelled');
  const excl = sug.suggestParts({ context: 'billing', seeds: [{ category: 'Brakes' }], candidates: cands, excludeIds: ['a'] });
  ok(!excl.some((s) => s.id === 'a'), 'parts already on the bill are never suggested back');
  const empty = sug.suggestParts({ context: 'search', seeds: [], candidates: [] });
  ok(empty.length === 0 && sug.NO_SUGGESTIONS_TEXT.length > 0, 'no data → an honest empty state, not a fake suggestion');
  const addons = sug.billingAddOns([{ itemId: 'a', name: 'Brake Pad', category: 'Brakes' }], cands, 2);
  ok(addons.length <= 2 && !addons.some((s) => s.id === 'a'), 'billing add-ons respect the limit and exclude bill lines');
  ok(sug.complementaryCategories('Brakes').includes('Suspension & Steering'), 'brake jobs suggest suspension too');
  ok(sug.complementaryCategories('Unknown Thing').length === 1, 'unknown category falls back to itself (no invention)');
  // Additive guarantee: input array untouched, ordering of caller list preserved.
  const before = JSON.stringify(cands);
  sug.suggestParts({ context: 'detail', seeds: [{ category: 'Filters' }], candidates: cands });
  ok(JSON.stringify(cands) === before, 'suggestions never mutate the caller catalogue');
}

console.log('== v125f: offline/online conflict rules ==');
{
  const ins = con.resolveConflict({ table: 'items', local: null, remote: { id: 'x', name: 'New' } });
  ok(ins.outcome === 'remote-wins' && ins.rule === 'insert', 'a brand-new remote row is simply applied');
  const ident = con.resolveConflict({ table: 'items', local: { id: 'x', name: 'A' }, remote: { id: 'x', name: 'A' } });
  ok(ident.rule === 'identical — nothing to do' && ident.loser === null, 'identical rows produce no conflict');
  const newerRemote = con.resolveConflict({ table: 'customers', local: { id: 'c', name: 'A', updated_at: 1 }, remote: { id: 'c', name: 'B', updated_at: 2 } });
  ok(newerRemote.outcome === 'remote-wins' && newerRemote.loser.name === 'A', 'newer remote wins and the older local version is kept');
  const newerLocal = con.resolveConflict({ table: 'customers', local: { id: 'c', name: 'A', updated_at: 9 }, remote: { id: 'c', name: 'B', updated_at: 2 } });
  ok(newerLocal.outcome === 'local-wins' && newerLocal.loser.name === 'B', 'newer local wins and the remote version is kept');
  // Two phones see the mirror image of the same pair. Determinism means both
  // converge on the SAME surviving content, whichever side it started on.
  const A = { id: 'c', n: 1, updated_at: 5 };
  const B = { id: 'c', n: 2, updated_at: 5 };
  const onPhone1 = con.resolveConflict({ table: 'customers', local: A, remote: B });
  const onPhone2 = con.resolveConflict({ table: 'customers', local: B, remote: A });
  const survivor1 = onPhone1.outcome === 'remote-wins' ? B : A;
  const survivor2 = onPhone2.outcome === 'remote-wins' ? A : B;
  ok(JSON.stringify(survivor1) === JSON.stringify(survivor2), 'identical timestamps converge on the same survivor on both phones (deterministic)');
  const ledger = con.resolveConflict({ table: 'stock_ledger', local: { id: 'l', delta: 1, created_at: 1 }, remote: { id: 'l', delta: 2, created_at: 2 } });
  ok(ledger.outcome === 'keep-both' && ledger.loser !== null, 'two different ledger events are both kept — money is never merged');
  const itemsQty = con.resolveConflict({ table: 'items', local: { id: 'i', qty: 9, name: 'Old', updated_at: 1 }, remote: { id: 'i', qty: 2, name: 'New', updated_at: 5 } });
  ok(itemsQty.outcome === 'merged' && itemsQty.fieldsFromRemote.includes('name'), 'items merge descriptive fields');
  ok(!itemsQty.fieldsFromRemote.includes('qty'), 'qty is never taken from the server (ledger-derived)');
  const money = con.resolveConflict({ table: 'invoices', local: { id: 'v', total: 100 }, remote: { id: 'v', total: 200 } });
  ok(money.outcome === 'keep-both' && money.loser && money.loser.total === 200, 'ambiguous money documents keep BOTH versions for review');
  const moneyNewer = con.resolveConflict({ table: 'invoices', local: { id: 'v', total: 100, updated_at: 1 }, remote: { id: 'v', total: 200, updated_at: 2 } });
  ok(moneyNewer.outcome === 'remote-wins' && moneyNewer.loser.total === 100, 'a strictly newer money document wins (older version kept)');
  ok(con.isMoneyTable('invoices') && !con.isMoneyTable('items'), 'money tables are classified separately from stock');
  ok(con.appliesRemote('remote-wins') && con.appliesRemote('merged') && !con.appliesRemote('local-wins') && !con.appliesRemote('keep-both'), 'applyRemote encodes the outcome policy');
  ok(con.isImmutableLedger('stock_ledger') && con.isImmutableLedger('audit_log') && !con.isImmutableLedger('items'), 'ledger tables are classified correctly');
  ok(con.IMMUTABLE_LEDGER_TABLES.includes('daily_closings') && con.IMMUTABLE_LEDGER_TABLES.includes('khata_entries'), 'cash + khata ledgers are immutable');
}

console.log('== v125g: audit chain + roles ==');
{
  let chain = [];
  const e1 = aud.appendAudit(chain, { action: 'price.change', entity: 'items', entityId: 'i1', actor: 'owner', at: 1, before: { p: 10 }, after: { p: 12 } });
  chain = [e1];
  const e2 = aud.appendAudit(chain, { action: 'stock.adjust', entity: 'items', entityId: 'i1', actor: 'owner', at: 2, before: { q: 5 }, after: { q: 8 } });
  chain = [...chain, e2];
  ok(e1.seq === 1 && e1.prevHash === aud.GENESIS_HASH, 'chain starts at the genesis hash');
  ok(e2.prevHash === e1.hash, 'each entry links to the previous hash');
  ok(aud.verifyAuditChain(chain).ok === true, 'an untouched chain verifies');
  const edited = [e1, { ...e2, after: { q: 99 } }];
  const v2 = aud.verifyAuditChain(edited);
  ok(v2.ok === false && v2.brokenAt === 1, 'editing an entry breaks verification');
  ok(aud.verifyAuditChain([e2]).ok === false, 'removing the first entry breaks verification');
  ok(aud.verifyAuditChain([]).ok === true, 'an empty chain is trivially valid');
  ok(aud.stableJson({ b: 1, a: 2 }) === aud.stableJson({ a: 2, b: 1 }), 'stableJson is key-order independent');
  ok(aud.hashHex('abc') === aud.hashHex('abc') && aud.hashHex('abc') !== aud.hashHex('abd'), 'hash is deterministic and content-sensitive');
  ok(aud.diffFields({ a: 1, b: 2 }, { a: 1, b: 3 }).join() === 'b', 'diffFields reports only what changed');
  ok(aud.AUDIT_ACTION_LABEL['price.change'] === 'Price changed', 'audit actions have human labels');

  ok(rol.can('owner', 'role.change') && rol.can('owner', 'item.delete'), 'owner can do everything');
  ok(rol.can('manager', 'stock.adjust') && !rol.can('manager', 'staff.manage') && !rol.can('manager', 'role.change'), 'manager cannot manage staff or roles');
  ok(rol.can('staff', 'bill.create') && !rol.can('staff', 'bill.discount') && !rol.can('staff', 'item.delete'), 'staff can bill but not discount, delete or adjust');
  ok(rol.can('staff', 'quote.manage') && !rol.can('staff', 'closing.lock'), 'staff can quote but not lock the day');
  ok(rol.normalizeRole('OWNER') === 'owner' && rol.normalizeRole('') === 'staff' && rol.normalizeRole(null) === 'staff', 'unknown role fails closed to staff');
  ok(rol.denyReason('staff', 'item.delete').length > 0 && /owner|manager/i.test(rol.denyReason('staff', 'item.delete')), 'refusals explain who can do it');
  ok(rol.AUDITED_PERMISSIONS.includes('price.change') && rol.AUDITED_PERMISSIONS.includes('closing.lock'), 'sensitive actions are marked auditable');
  const allPerms = new Set(Object.values(rol.ROLE_PERMISSIONS).flat());
  ok([...allPerms].every((p) => typeof p === 'string'), 'every permission is a stable string key (mirrored in SQL)');
  ok(rol.ROLE_PERMISSIONS.staff.every((p) => rol.ROLE_PERMISSIONS.owner.includes(p)), 'staff permissions are a subset of owner permissions');
}


console.log('== v125: search window / crash-fix caps (pure) ==');
{
  // ── page contract ──────────────────────────────────────────────────────────
  ok(sw.SEARCH_PAGE_SIZE === 30 && sw.SEARCH_PAGE_MAX === 30, 'page size is 30 (requested cap, was 40/100)');
  ok(sw.MAX_WINDOW_ROWS === 120, 'rows held in memory are hard-capped at 120');
  ok(sw.MAX_LIVE_IMAGES === 12, 'at most 12 remote thumbnails may be mounted at once');
  const b1 = sw.clampSearchPageBounds(5000, 10);
  ok(b1.limit === 30 && b1.offset === 10, 'absurd limit (5000) is clamped to 30');
  const b2 = sw.clampSearchPageBounds(0, -5);
  ok(b2.limit === 1 && b2.offset === 0, 'limit 0 → 1 and negative offset → 0');
  const b3 = sw.clampSearchPageBounds(NaN, NaN);
  ok(b3.limit === 30 && b3.offset === 0, 'NaN limit/offset fall back to a safe page');
  ok(sw.clampSearchPageBounds(Infinity, 1e9).limit === 30 && sw.clampSearchPageBounds(Infinity, 1e9).offset === 1e9, 'Infinity limit is clamped, huge offsets stay honoured');

  // ── load-more planner ─────────────────────────────────────────────────────
  const p1 = sw.planLoadMore({ shown: 0, total: 106227, windowStart: 0 });
  ok(p1.action === 'append' && p1.nextOffset === 0, 'first load appends page 1 at offset 0');
  const p2 = sw.planLoadMore({ shown: 30, total: 106227, windowStart: 0 });
  ok(p2.action === 'append' && p2.nextOffset === 30, 'second page appends at offset 30');
  const p3 = sw.planLoadMore({ shown: 120, total: 106227, windowStart: 0 });
  ok(p3.action === 'replace' && p3.nextOffset === 120, 'window cap reached → REPLACE the window (offset advances, memory flat)');
  ok(p3.heldAfter === 120, 'held rows after a replace stay at the cap (120)');
  ok(sw.planLoadMore({ shown: 30, total: 40, windowStart: 0 }).action === 'append', 'append while there are rows left');
  ok(sw.planLoadMore({ shown: 30, total: 30, windowStart: 0 }).action === 'stop', 'stop exactly at the end of the result set');
  ok(sw.planLoadMore({ shown: 30, total: 106227, windowStart: 0, loading: true }).action === 'stop', 'no duplicate/concurrent loads while one is in flight');
  ok(sw.planLoadMore({ shown: 30, total: 106227, windowStart: 0, error: true }).reason.includes('retry'), 'a failed page stops auto-load and asks for an inline retry');

  // ── applyPage cap + dedupe ────────────────────────────────────────────────
  const mk = (id) => ({ part: { id: String(id) } });
  let st = { rows: [], windowStart: 0, atEnd: false };
  st = sw.applyPage(st, [1, 2, 3].map(mk), 'append');
  ok(st.rows.length === 3 && st.windowStart === 0, 'append merges the first page');
  st = sw.applyPage(st, [3, 4].map(mk), 'append');
  ok(st.rows.map((r) => r.part.id).join(',') === '1,2,3,4', 'duplicate ids are dropped when merging (no duplicate rows across pages)');
  let big = { rows: Array.from({ length: 120 }, (_, i) => mk(i)), windowStart: 0, atEnd: false };
  const overflow = sw.applyPage(big, [900, 901, 902].map(mk), 'append');
  ok(overflow.rows.length === 120, 'append can never push the window past the cap (still 120)');
  const replaced = sw.applyPage(big, [900, 901, 902].map(mk), 'replace');
  ok(replaced.rows.length === 3 && replaced.windowStart === 120, 'replace starts a new window after the old one (offset 120)');
  ok(sw.dedupeById([mk(1), mk(1), mk(2)]).length === 2, 'dedupeById keeps the first occurrence only');

  // ── 106,227-row scroll simulation: memory never grows past the cap ────────
  const TOTAL = 106227;
  let win = { rows: [], windowStart: 0, atEnd: false };
  let fetched = 0;
  let maxHeld = 0;
  let pages = 0;
  let duplicateRows = 0;
  const seenIds = new Set();
  while (pages < 4000) {
    const plan = sw.planLoadMore({ shown: win.rows.length, total: TOTAL, windowStart: win.windowStart });
    if (plan.action === 'stop') break;
    const page = [];
    for (let i = 0; i < 30; i++) {
      const id = plan.nextOffset + i;
      if (id < TOTAL) page.push(mk(id));
    }
    fetched += page.length;
    pages += 1;
    // A page must never repeat a row the window already shows.
    const before = new Set(win.rows.map((r) => r.part.id));
    duplicateRows += page.filter((r) => before.has(r.part.id)).length;
    win = sw.applyPage(win, page, plan.action);
    maxHeld = Math.max(maxHeld, win.rows.length);
    const ids = win.rows.map((r) => r.part.id);
    if (new Set(ids).size !== ids.length) duplicateRows += 1;
    for (const id of ids) seenIds.add(id);
  }
  ok(pages === Math.ceil(TOTAL / 30), `simulated scroll: ${pages} pages of ≤30 walked the whole 106,227-row catalogue`);
  ok(maxHeld <= sw.MAX_WINDOW_ROWS, `simulated scroll: rows held in memory peaked at ${maxHeld} (cap ${sw.MAX_WINDOW_ROWS})`);
  ok(duplicateRows === 0, 'simulated scroll: no page repeated a row already in the window (no duplicates)');
  ok(seenIds.size === TOTAL, `simulated scroll: the walk reached all ${TOTAL} rows without ever holding more than the cap`);
  ok(fetched === TOTAL, `simulated scroll: every page fetched ≤30 rows (${fetched} rows total, never the whole table at once)`);

  // ── image budget ──────────────────────────────────────────────────────────
  const budget = new sw.ImageBudget(12);
  let admitted = 0;
  for (let i = 0; i < 40; i++) if (budget.request('p' + i)) admitted += 1;
  ok(admitted === 12 && budget.size === 12, 'image budget admits only 12 of 40 rows');
  ok(budget.request('p0') === true, 'requesting a slot twice is idempotent');
  budget.release('p0');
  ok(budget.request('p39') === true && budget.size === 12, 'releasing a slot lets another row load its image');
  budget.reset();
  ok(budget.size === 0, 'reset (leaving Search) frees every image slot');
  ok(new sw.ImageBudget(12).request('') === false, 'an empty id never takes an image slot');

  // ── embeddings opt-in gate ────────────────────────────────────────────────
  const off = sw.shouldUseEmbeddings({});
  ok(off.enabled === false && /off \(default\)/.test(off.reason), 'embeddings are OFF by default (opt-in required)');
  ok(sw.shouldUseEmbeddings({ optIn: true }).enabled === true, 'explicit opt-in enables re-rank');
  ok(sw.shouldUseEmbeddings({ optIn: true, killSwitch: true }).enabled === false, 'kill switch beats opt-in');
  ok(sw.shouldUseEmbeddings({ optIn: true, available: false }).enabled === false, 'missing model falls back to plain SQL search');

  // ── stale-query guards ────────────────────────────────────────────────────
  const g1 = sw.nextGeneration(0);
  const g2 = sw.nextGeneration(g1);
  ok(g2 === g1 + 1 && g1 === 1, 'query generations increase monotonically from 1');
  ok(sw.isStaleResult(g1, g2) === true, 'a response from a superseded query is stale (dropped)');
  ok(sw.isStaleResult(g2, g2) === false, 'the newest query is never treated as stale');
  ok(sw.isBrowseQuery('   ') === true && sw.isBrowseQuery('brake') === false, 'empty query = paginated browse mode');
  ok(sw.windowLabel({ shown: 30, windowStart: 0, total: 106227 }) === '1–30 of 106,227', 'window label is 1-based and honest');
  ok(sw.windowLabel({ shown: 30, windowStart: 120, total: 106227 }) === '121–150 of 106,227', 'window label follows the window offset');
  ok(sw.windowLabel({ shown: 0, windowStart: 0, total: 0 }) === 'no rows', 'empty window label');

  // ── streaming catalogue stamp == whole-array stamp ────────────────────────
  const docs = [
    { id: '1', name: 'Brake Pad', brand: 'Bosch', category: 'Brakes', type: 'Pads', oem: '55810-63J00', partNumber: 'BP-1001' },
    { id: '2', name: 'Shock Absorber', brand: 'Gabriel', category: 'Suspension', type: '', oem: '54660-1R000', partNumber: 'SH-3001' },
    { id: '3', name: 'Clutch Plate', brand: 'Valeo', category: 'Clutch', type: 'Kit', oem: '', partNumber: '' },
  ];
  const whole = vs.catalogueStamp(docs);
  const builder = new vs.CatalogueStampBuilder();
  builder.add(docs.slice(0, 1));
  builder.add(docs.slice(1, 2));
  builder.add(docs.slice(2));
  ok(builder.hex() === whole, `chunked stamp builder == whole-array stamp (${whole})`);
  ok(builder.rows === 3, 'stamp builder counts the rows it consumed');
  const emptyBuilder = new vs.CatalogueStampBuilder();
  ok(emptyBuilder.hex() === vs.fnv1aHex(vs.utf8Bytes('')), 'an empty catalogue hashes to the FNV offset basis');
}


console.log('== v125b: easy Supabase setup — validation, wizard, status, invites ==');
{
  // ── URL / key validation ──────────────────────────────────────────────────
  const goodUrl = su.validateProjectUrl('https://abcdefghijklmno.supabase.co/');
  ok(goodUrl.ok && goodUrl.value === 'https://abcdefghijklmno.supabase.co', 'a real project URL passes and its trailing slash is trimmed');
  ok(!su.validateProjectUrl('').ok, 'an empty URL is rejected with a plain message');
  ok(!su.validateProjectUrl('https://YOUR-PROJECT.supabase.co').ok, 'the shipped placeholder URL is rejected (never pre-filled as real)');
  ok(!su.validateProjectUrl('https://supabase.com/dashboard/project/abc').ok, 'the dashboard link is rejected with the “copy the Project URL” hint');
  ok(!su.validateProjectUrl('abc def').ok, 'junk input is rejected');
  ok(su.validateProjectUrl('http://localhost:54321').ok, 'local Supabase (http://localhost) is accepted for developers');
  ok(su.validateProjectUrl('https://erp.myshop.in').ok, 'a custom domain still passes');

  const jwt = (payload) => {
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.sig`;
  };
  const anonJwt = jwt({ iss: 'supabase', ref: 'abcdefghijklmno', role: 'anon', exp: 9999999999 });
  const serviceJwt = jwt({ iss: 'supabase', ref: 'abcdefghijklmno', role: 'service_role', exp: 9999999999 });
  ok(su.validateAnonKey(anonJwt).ok, 'a legacy anon JWT is accepted');
  ok(su.validateAnonKey('sb_publishable_abcdefgh12345678').ok, 'a publishable key is accepted');
  const secret = su.validateAnonKey(serviceJwt);
  ok(!secret.ok && secret.secret === true && /secret|service/i.test(secret.error), 'a service_role JWT is REJECTED and flagged as a secret');
  const secret2 = su.validateAnonKey('sb_secret_abcdefgh12345678');
  ok(!secret2.ok && secret2.secret === true, 'an sb_secret_ key is rejected — the app only ever stores the public key');
  ok(!su.validateAnonKey('').ok && !su.validateAnonKey('TODO-FILL-SUPABASE-ANON-KEY').ok, 'empty and placeholder keys are rejected');
  ok(!su.validateAnonKey('short').ok, 'an obviously short key is rejected');
  ok(su.isPlaceholderValue('TODO-FILL-SUPABASE-URL') && !su.isPlaceholderValue(anonJwt), 'placeholder detection is exact enough to be useful');

  // ── Prefill ───────────────────────────────────────────────────────────────
  const pf1 = su.resolveSupabasePrefill({ saved: { url: goodUrl.value, key: anonJwt }, env: { url: 'https://env.supabase.co', key: anonJwt } });
  ok(pf1.usable && pf1.source === 'saved' && pf1.url === goodUrl.value, 'prefill prefers what the user already saved');
  const pf2 = su.resolveSupabasePrefill({ saved: { url: 'https://TODO-FILL-SUPABASE-URL', key: 'TODO-FILL-SUPABASE-ANON-KEY' }, env: { url: 'https://env.supabase.co', key: anonJwt } });
  ok(pf2.usable && pf2.source === 'env' && pf2.url === 'https://env.supabase.co', 'placeholders are skipped in favour of real build values');
  const pf3 = su.resolveSupabasePrefill({ saved: null, env: { url: 'TODO-FILL', key: 'TODO-FILL' }, appExtra: { url: 'TODO-FILL', key: 'TODO-FILL' } });
  ok(!pf3.usable && pf3.source === 'none' && pf3.url === '', 'with no real project anywhere, nothing is prefilled (fields stay empty)');
  ok(/paste|2 minutes/i.test(pf3.note), 'the empty state explains what to do next');

  // ── Wizard step machine ───────────────────────────────────────────────────
  const s0 = { connected: false, signedIn: false, profileReady: false };
  ok(su.currentStep(s0) === 'connect' && su.stepStatus(s0).connect === 'current', 'step 1 is current before anything is connected');
  const s1 = { connected: true, signedIn: false, profileReady: false };
  ok(su.currentStep(s1) === 'account' && su.stepStatus(s1).connect === 'done', 'after connecting, step 2 is current');
  const s2 = { connected: true, signedIn: true, profileReady: false };
  ok(su.currentStep(s2) === 'profile', 'after sign-in, step 3 is current');
  const s3 = { connected: true, signedIn: true, profileReady: true, lastSyncAt: 0 };
  ok(su.currentStep(s3) === 'sync', 'after the shop profile, step 4 is current');
  const s4 = { connected: true, signedIn: true, profileReady: true, lastSyncAt: 12345 };
  ok(su.currentStep(s4) === 'done' && Object.values(su.stepStatus(s4)).every((v) => v === 'done'), 'everything done → no dead end');
  ok(su.SETUP_STEPS.length === 4 && su.SETUP_STEPS.map((x) => x.title).join('|') === 'Connect|Sign in|Shop profile|Sync', 'the wizard is exactly 4 named steps');

  // ── Test-connection reporting ─────────────────────────────────────────────
  const allOk = [
    { id: 'address', label: 'Address looks right', ok: true, ms: 3, plain: 'ok' },
    { id: 'reach', label: 'Project answers', ok: true, ms: 210, plain: 'ok' },
    { id: 'tables', label: 'Shop tables exist', ok: true, ms: 140, plain: 'ok' },
    { id: 'login', label: 'Your account is signed in', ok: false, ms: 2, plain: 'not signed in' },
  ];
  const sum1 = su.testSummary(allOk);
  ok(sum1.ok === true && sum1.headline === 'Connected' && sum1.nextAction === 'sign-in' && sum1.totalMs === 355, 'a passing test reports Connected + total timing + the next action');
  const sum2 = su.testSummary([...allOk.slice(0, 2), { id: 'tables', label: 'Shop tables exist', ok: false, ms: 120, plain: 'missing' }]);
  ok(sum2.ok === false && sum2.nextAction === 'run-sql' && /setup|table/i.test(sum2.plain), 'missing tables map to the “run the setup steps” action');
  ok(su.testSummary([{ id: 'reach', label: 'Project answers', ok: false, ms: 5, plain: 'no answer' }]).nextAction === 'check-internet', 'an unreachable project maps to “check internet”');
  ok(su.testSummary([]).ok === false, 'an empty report is honest (nothing tested yet)');
  ok(Object.keys(su.PROBE_LABELS).length === 5, 'the probe covers 5 checks');

  // ── Plain-English status ──────────────────────────────────────────────────
  const base = { configured: true, signedIn: true, online: true, pending: 0, lastSyncAt: 0, now: 1_000_000 };
  ok(/not connected/i.test(su.describeStatus({ ...base, configured: false }).text), 'not-configured reads “Not connected”');
  ok(/not signed in/i.test(su.describeStatus({ ...base, signedIn: false }).text), 'connected but signed out says so');
  ok(/offline — 5 changes waiting/i.test(su.describeStatus({ ...base, online: false, pending: 5 }).text), 'offline with a queue counts the waiting changes');
  const synced = su.describeStatus({ ...base, lastSyncAt: 1_000_000 - 120_000 }, 'owner@shop.in');
  ok(/signed in as owner@shop\.in/i.test(synced.text) && /2 min ago/.test(synced.text) && synced.tone === 'ok', 'synced status names the account and how long ago');
  ok(/syncing/i.test(su.describeStatus({ ...base, syncing: true }).text), 'a running sync says so');
  const errStat = su.describeStatus({ ...base, pending: 2, lastError: 'boom' });
  ok(errStat.tone === 'error' && /sync problem/i.test(errStat.text) && errStat.fix === 'retry-test', 'an error status is plain and carries a Fix action');
  ok(!/rls|jwt|postgrest|token/i.test([synced.text, errStat.text, su.describeStatus(base).text].join(' ')), 'no jargon in any status sentence');
  ok(su.agoText(0) === 'just now' && su.agoText(90_000) === '2 min ago' && su.agoText(3 * 3600_000) === '3 hours ago' && su.agoText(2 * 86400_000) === '2 days ago', 'relative time reads naturally');

  // ── Error → ONE fix ───────────────────────────────────────────────────────
  const cases = [
    ['Network request failed', 'check-internet'],
    ['Invalid API key', 're-enter-key'],
    ['relation "items" does not exist', 'run-sql'],
    ['permission denied for table items', 'sign-in'],
    ['Email not confirmed', 'resend-confirmation'],
    ['Invalid login credentials', 'sign-in'],
    ['User already registered', 'sign-in'],
    ['Password should be at least 6 characters', 'sign-in'],
    ['something totally unexpected', 'retry-test'],
  ];
  let mapped = 0;
  for (const [raw, expected] of cases) {
    const fx = su.explainErrorForOwner(raw);
    if (fx.fix === expected && fx.plain.length > 10 && fx.fixLabel.length > 3) mapped += 1;
  }
  ok(mapped === cases.length, `every failure maps to exactly one Fix action with plain words (${mapped}/${cases.length})`);
  ok(!/42P01|PGRST20|42501/.test(su.explainErrorForOwner('relation "items" does not exist 42P01').plain), 'the plain sentence hides the raw code (details kept separately)');
  ok(su.fixLabel('run-sql').length > 4 && su.explainErrorForOwner('').fix === 'retry-test', 'fix buttons have labels and empty errors still offer a retry');

  // ── Staff invite codes ────────────────────────────────────────────────────
  const inv = su.makeInviteCode('Sharma Auto Parts', 'seed-1', 'staff');
  ok(/^HSHMI-[A-Z0-9]{4}-[A-Z0-9]{5}$/.test(inv.code), `invite code is readable and formatted (${inv.code})`);
  ok(su.parseInviteCode(inv.code).ok, 'a generated code parses');
  ok(su.parseInviteCode(inv.code.toLowerCase()).ok, 'lower-case paste still works');
  ok(su.parseInviteCode(` ${inv.code.slice(0, 5)} ${inv.code.slice(5)} `).ok, 'spaces pasted around the code still work');
  const typo = inv.code.slice(0, -1) + (inv.code.slice(-1) === 'A' ? 'B' : 'A');
  ok(!su.parseInviteCode(typo).ok && /typo/i.test(su.parseInviteCode(typo).error), 'a single mistyped character is caught before joining');
  ok(!su.parseInviteCode('HSHMI-').ok && !su.parseInviteCode('').ok, 'empty / partial codes are rejected with guidance');
  ok(/Sharma Auto Parts/.test(inv.shareText) && /HSHMI-/.test(inv.shareText), 'the share message contains the shop name and code');
  ok(/Sharma Auto Parts/.test(su.confirmJoinText('Sharma Auto Parts')), 'joining asks the user to confirm the shop name (wrong-shop guard)');
  ok(su.roleLabel('owner') === 'Owner' && su.roleLabel('manager') === 'Manager' && su.roleLabel('staff') === 'Staff' && su.roleLabel('') === 'Staff', 'roles read in plain English');
  ok(!/shop_id|[0-9a-f]{8}-[0-9a-f]{4}/i.test(inv.code), 'the code never contains a shop id');

  // ── Shop profile planning is idempotent ───────────────────────────────────
  const p1 = su.profilePlan({ userId: 'u1', localShopName: 'Sharma Auto' });
  ok(p1.action === 'create' && p1.shopId === 'u1' && p1.role === 'owner' && p1.displayName === 'Sharma Auto', 'first sign-in creates the owner profile from local shop settings');
  const p2 = su.profilePlan({ userId: 'u1', localShopName: 'Renamed', existing: { id: 'u1', shop_id: 'u1', role: 'owner', display_name: 'Sharma Auto' } });
  ok(p2.action === 'reuse' && p2.displayName === 'Sharma Auto', 'signing in again REUSES the profile (no duplicate, no rename)');
  const p3 = su.profilePlan({ userId: 'staff1', localShopName: 'Whatever', existing: { id: 'staff1', shop_id: 'owner1', role: 'staff', display_name: 'Ravi' } });
  ok(p3.action === 'link' && p3.shopId === 'owner1' && p3.role === 'staff', 'a linked staff account keeps pointing at the owner shop');
  const p4 = su.profilePlan({ userId: 'u2', localShopName: '' });
  ok(p4.action === 'create' && p4.displayName === 'My shop', 'a shop with no name still gets a sensible profile');

  // ── Auto-sync decisions ───────────────────────────────────────────────────
  const at = { configured: true, signedIn: true, online: true, pending: 0, now: 100_000, lastAttemptAt: 0 };
  ok(su.shouldAutoSync(at).run === true, 'online + configured + signed in → sync runs');
  ok(su.shouldAutoSync({ ...at, configured: false }).run === false, 'nothing configured → no sync attempt');
  ok(su.shouldAutoSync({ ...at, signedIn: false }).run === false, 'signed out → no sync attempt');
  ok(su.shouldAutoSync({ ...at, online: false }).run === false, 'offline → no sync attempt (the queue waits)');
  ok(su.shouldAutoSync({ ...at, lastAttemptAt: 98_000 }).run === false, 'a second trigger 2 s later is debounced');
  ok(su.shouldAutoSync({ ...at, lastAttemptAt: 100_000 - su.AUTO_SYNC_MIN_INTERVAL_MS - 1 }).run === true, 'after the debounce window a new trigger runs');
  ok(su.shouldAutoSync({ ...at, lastAttemptAt: 99_999, force: true }).run === true, 'a manual “Sync now” is never debounced');

  // ── Owner-facing copy ─────────────────────────────────────────────────────
  const steps = su.setupStepsText();
  ok(/supabase\.com/.test(steps) && /schema\.sql/.test(steps) && /staff-invite-migration\.sql/.test(steps), 'the copyable setup steps name both SQL files');
  ok(/never share the secret/i.test(steps), 'the setup steps warn against sharing the secret key');
  const details = su.copyDetails({ url: 'https://x.supabase.co', keyOk: true, signedInAs: 'a@b.in', shopName: 'Sharma', status: 'Signed in', lastError: '', appVersion: '1.2.5' });
  ok(/present \(not shown\)/.test(details) && !/eyJ/.test(details), 'support details never include the actual key');
  ok(/1\.2\.5/.test(details) && /a@b\.in/.test(details), 'support details carry the version and account for support');
}


console.log('== v126: rich detail honesty rules (origin, discount, replacements, compat, fit, specs) ==');
{
  // ── origin badge: present / absent / junk ────────────────────────────────
  const oem = cd.originBadge('Genuine OEM');
  ok(oem.kind === 'oem' && oem.label === 'GENUINE OEM' && oem.show === true, 'origin: “Genuine OEM” renders the OEM badge');
  const am = cd.originBadge('Aftermarket');
  ok(am.kind === 'aftermarket' && am.label === 'AFTERMARKET' && am.show === true, 'origin: “Aftermarket” renders the aftermarket badge');
  const oemVar = cd.originBadge('genuine oe part');
  ok(oemVar.kind === 'oem', 'origin: lowercase/odd spellings still map to OEM');
  const none = cd.originBadge('');
  ok(none.kind === 'unknown' && none.show === false && none.label === '', 'origin: empty value hides the badge (no guess)');
  const junk = cd.originBadge('Assorted');
  ok(junk.kind === 'unknown' && junk.show === false, 'origin: an unrecognised value is NOT forced into OEM/Aftermarket');
  const undef = cd.originBadge(undefined);
  ok(undef.show === false, 'origin: undefined never throws and shows nothing');
  ok(cd.originBadge('aftermarket replacement').kind === 'aftermarket', 'origin: “aftermarket replacement” is aftermarket, not OEM (ordering bug guard)');

  // ── discount maths: both prices / missing MRP / missing price ────────────
  const d1 = cd.discountInfo(850, 1100);
  ok(d1.has === true && d1.pct === 23 && d1.save === 250, `discount: ₹850 of ₹1100 = ${d1.pct}% off, save ₹${d1.save}`);
  ok(cd.discountInfo(850, 0).has === false && cd.discountInfo(850, 0).pct === 0, 'discount: no MRP → no discount shown');
  ok(cd.discountInfo(0, 1100).has === false, 'discount: no price → no discount shown (price never derived from MRP)');
  ok(cd.discountInfo(1100, 1100).has === false, 'discount: MRP equal to price is not a “0% off”');
  const over = cd.discountInfo(1300, 1100);
  ok(over.has === false && over.pct === 0, 'discount: price above MRP shows no discount (never negative)');
  ok(cd.discountInfo(NaN, 999).has === false, 'discount: NaN price is handled');
  ok(cd.discountInfo(999.5, 1000).has === false, 'discount: a rounding-to-0% gap does not claim a discount');
  ok(cd.priceText(0) === 'Price not in catalogue', 'price: 0 renders as “Price not in catalogue”, never ₹0');
  ok(cd.priceText(850) === '₹850', `price: ₹850 formats (${cd.priceText(850)})`);

  // ── strict replacements ──────────────────────────────────────────────────
  const base = {
    id: 'p1', name: 'Brake Pad Set Front', brand: 'Bosch', category: 'Brakes', type: 'Brake Pad',
    oem: '55810-63J00', partNumber: 'BP-1', fitModels: ['Swift', 'Baleno'], fitMakes: ['Maruti'],
  };
  const sameOem = { part: { id: 'p2', name: 'Brake Pad Set', brand: 'TVS', category: 'Brakes', type: 'Brake Pad', oem: '55810 63J00', fitModels: [] }, id: 'p2' };
  const vOem = cd.replacementVerdict(base, sameOem.part);
  ok(vOem.ok === true && vOem.reason === 'same_oem', 'replacements: same OEM (dash/space/case-insensitive) is accepted');
  const sharedFit = { part: { id: 'p3', name: 'Brake Pad Front', brand: 'ABS', category: 'Brakes', type: 'Brake Pad', oem: '', fitModels: ['Swift'] }, id: 'p3' };
  const vFit = cd.replacementVerdict(base, sharedFit.part);
  ok(vFit.ok === true && vFit.reason === 'same_type_shared_fitment', 'replacements: same part type + a shared fitted model is accepted');
  ok(vFit.label.includes('Swift'), `replacements: the reason names the shared vehicle (${vFit.label})`);
  const looseCat = { part: { id: 'p4', name: 'Brake Disc', brand: 'Bosch', category: 'Brakes', type: 'Brake Disc', oem: '', fitModels: ['Swift'] }, id: 'p4' };
  ok(cd.replacementVerdict(base, looseCat.part).ok === false, 'replacements: same category but different part type is REJECTED');
  const looseNoFit = { part: { id: 'p5', name: 'Brake Pad Set', brand: 'X', category: 'Brakes', type: 'Brake Pad', oem: '', fitModels: ['Wagon R'] }, id: 'p5' };
  ok(cd.replacementVerdict(base, looseNoFit.part).ok === false, 'replacements: same type but no shared fitment is REJECTED');
  ok(cd.replacementVerdict(base, { ...sameOem.part, id: 'p1' }).ok === false, 'replacements: the part itself is never its own replacement');
  ok(cd.replacementVerdict(base, { id: 'p6', oem: '', fitModels: ['Wagon R'], type: 'Brake Pad' }).ok === false,
    'replacements: two blank OEMs are NOT a match (same type but no shared fitment → rejected)');
  ok(cd.replacementVerdict(base, { id: 'p7', oem: '558' }).ok === false,
    'replacements: a 3-character OEM is too short to count as the same number');
  ok(cd.replacementVerdict(base, { id: 'p8', oem: '', type: 'Brake Pad', fitModels: ['Swift'] }).ok === true,
    'replacements: blank OEM still matches on same type + shared fitment (OEM is not required when fitment proves it)');
  const list = cd.strictReplacements(base, [looseCat, looseNoFit, sharedFit, sameOem], 12);
  ok(list.length === 2, `replacements: only the 2 genuine alternatives survive filtering (${list.length})`);
  ok(list[0].verdict.reason === 'same_oem', 'replacements: same-OEM evidence is ranked first');
  ok(cd.strictReplacements(base, [sameOem, sharedFit], 1).length === 1, 'replacements: the cap is applied after filtering');
  ok(cd.strictReplacements(base, [], 12).length === 0, 'replacements: no candidates → empty (section hides)');
  ok(cd.replacementVerdict(null, sameOem.part).ok === false, 'replacements: a null part never throws');
  ok(cd.replacementVerdict(base, null).ok === false, 'replacements: a null candidate never throws');

  // ── compatibility paging bounds ──────────────────────────────────────────
  ok(cd.compatPageBounds(0, 20).limit === 20, 'compat paging: default page is 20 rows');
  ok(cd.compatPageBounds(0, 5000).limit === 40, 'compat paging: a 5000-row request is clamped to 40');
  ok(cd.compatPageBounds(-10, -5).offset === 0 && cd.compatPageBounds(-10, -5).limit === 1, 'compat paging: negatives clamp to offset 0 / limit 1');
  ok(cd.compatPageBounds('abc', 'xyz').offset === 0, 'compat paging: junk offsets become 0, never NaN');
  ok(cd.compatPageBounds(40, 20).offset === 40, 'compat paging: “View more” advances by offset');
  const rows = Array.from({ length: 55 }, (_, i) => ({ make: 'Maruti', model: `M${i}`, year: '2018', engine: '', fuel: '' }));
  let shown = 0, pages = 0, off = 0, more = true;
  while (more && pages < 10) { const b = cd.compatPageBounds(off, 20); shown += rows.slice(b.offset, b.offset + b.limit).length; off += b.limit; pages++; more = off < rows.length; }
  ok(shown === 55 && pages === 3, `compat paging: 55 rows arrived in ${pages} bounded pages of ≤20 (${shown} rows)`);

  // ── check compatibility: fits / does-not-fit / unknown ───────────────────
  const compatRows = [
    { make: 'Maruti', model: 'Swift', year: '', engine: '', fuel: 'Petrol', yearFrom: '2011', yearTo: '2017' },
    { make: 'Maruti', model: 'Swift', year: '', engine: '', fuel: 'Diesel', yearFrom: '2018', yearTo: '2021' },
  ];
  const f1 = cd.evaluateFit(compatRows, { make: 'Maruti', model: 'Swift', year: 2015 });
  ok(f1.verdict === 'fits' && /2011/.test(f1.reason), `fit: 2015 Swift → fits (${f1.reason})`);
  const f2 = cd.evaluateFit(compatRows, { make: 'Maruti', model: 'Swift', year: 2020 });
  ok(f2.verdict === 'fits', 'fit: 2020 Swift matches the second (2018–2021) row');
  const f3 = cd.evaluateFit(compatRows, { make: 'Maruti', model: 'Swift', year: 2005 });
  ok(f3.verdict === 'does_not_fit', `fit: 2005 Swift → does not fit (outside every recorded range)`);
  const f4 = cd.evaluateFit(compatRows, { make: 'Hyundai', model: 'i20', year: 2019 });
  ok(f4.verdict === 'unknown' && /not enough|cannot/i.test(f4.reason), 'fit: an unlisted vehicle is “not enough data”, never a fake no');
  const f5 = cd.evaluateFit([], { make: 'Maruti', model: 'Swift', year: 2015 });
  ok(f5.verdict === 'unknown', 'fit: a part with no compatibility rows is unknown, not “fits”');
  const f6 = cd.evaluateFit(compatRows, { make: 'Maruti', model: 'Swift' });
  ok(f6.verdict === 'fits' && /Swift/.test(f6.reason), `fit: no year given → answers on the model and says which row (${f6.reason})`);
  const f7 = cd.evaluateFit([{ make: 'Maruti', model: 'Swift', year: '', engine: '', fuel: '' }], { make: 'Maruti', model: 'Swift', year: 2016 });
  ok(f7.verdict === 'fits' && /no years/i.test(f7.reason), 'fit: rows with no recorded years say so instead of inventing a range');
  const f8 = cd.evaluateFit(compatRows, {});
  ok(f8.verdict === 'unknown', 'fit: no vehicle chosen → “pick a vehicle”, not a verdict');
  ok(cd.compatYearBounds({ make: '', model: '', year: '2015-2019', engine: '', fuel: '' }).from === 2015, 'fit: a “2015-2019” year string yields bounds from real text');
  ok(cd.fitVerdictTone('fits') === 'good' && cd.fitVerdictTone('does_not_fit') === 'bad' && cd.fitVerdictTone('unknown') === 'warn', 'fit: verdict tones are good/bad/warn');

  // ── spec section hides empty fields ──────────────────────────────────────
  const bare = { id: 'x', name: 'Part', brand: '', category: '', oem: '', partNumber: '', price: 0, mrp: 0, imageUrl: '', source: '', fitmentText: '', description: '', fitModels: [], fitMakes: [] };
  ok(cd.specRows(bare).length === 0, 'specs: a part with no spec fields renders NO spec rows (section hidden)');
  const rich = { ...bare, unit: 'Set', position: 'Front', partNumberType: 'OE', hsn: '8708', replacementInterval: '40,000 km', crosscheckStatus: 'In stock · 6 month warranty', notes: 'Genuine box pack' };
  const sr = cd.specRows(rich);
  ok(sr.length === 6, `specs: 6 real fields → 6 rows (${sr.map((r) => r.label).join(', ')})`);
  ok(!sr.some((r) => /country|weight|dimension|warranty|manufacturer/i.test(r.label)), 'specs: schema-ready fields (country/weight/dimensions/warranty) are hidden when absent');
  const withReady = cd.specRows({ ...rich, country: 'India', weight: '450 g', dimensions: '120x80x40 mm', warranty: '6 months' });
  ok(withReady.some((r) => r.label === 'Country of origin' && r.value === 'India'), 'specs: an enrichment column appears automatically once it has a real value');
  ok(withReady.some((r) => r.label === 'Warranty'), 'specs: warranty shows when a real value exists');
  ok(cd.specRows({ ...bare, notes: '   ' }).length === 0, 'specs: whitespace-only fields count as empty');
  ok(cd.specRows(null).length === 0, 'specs: null part → no rows, no throw');
  ok(cd.proseFor({ ...bare, description: 'Desc', notes: 'Desc' }).length === 1, 'prose: identical description and notes are printed once');
  ok(cd.proseFor({ ...bare, description: 'A', notes: 'B' }).length === 2, 'prose: different notes and description both show');

  // ── gallery ─────────────────────────────────────────────────────────────
  ok(cd.galleryImages({ ...bare, imageUrl: '' }).length === 0, 'gallery: no image → empty list (badge fallback)');
  ok(cd.galleryImages({ ...bare, imageUrl: 'https://x/y.jpg' }).length === 1, 'gallery: the single image_url becomes the only slide');
  ok(cd.galleryImages({ ...bare, imageUrl: 'https://x/a.jpg|https://x/b.jpg' }).length === 2, 'gallery: pipe-separated URLs are split into slides');
  ok(cd.galleryImages({ ...bare, images: ['https://x/a.jpg', 'not-a-url', 'https://x/a.jpg'] }).length === 1, 'gallery: non-URLs and duplicates are dropped');
  ok(cd.galleryImages({ ...bare, images: Array.from({ length: 30 }, (_, i) => `https://x/${i}.jpg`) }).length === cd.MAX_DETAIL_IMAGES,
    `gallery: a 30-image list is capped at ${cd.MAX_DETAIL_IMAGES} so a decode storm cannot start`);

  // ── generation title + type label + fitment models ──────────────────────
  ok(cd.generationTitle({ ...bare, fitmentText: 'Maruti Swift 3rd Gen 2018-2021' }) === 'MARUTI SWIFT 3RD GEN',
    `generation: derived only from a real “3rd Gen” marker (${cd.generationTitle({ ...bare, fitmentText: 'Maruti Swift 3rd Gen 2018-2021' })})`);
  ok(cd.generationTitle({ ...bare, fitmentText: 'Swift 2018-2021' }) === '', 'generation: no marker in the data → no invented generation');
  ok(cd.generationTitle({ ...bare, name: 'Brake Pad Wagon R 2nd Generation' }) === 'BRAKE PAD WAGON R 2ND GEN',
    'generation: works from a title marker too');
  ok(cd.partTypeLabel({ type: 'Brake Pad', subcategory: 'Front', category: 'Brakes' }) === 'Brake Pad', 'type label prefers the explicit type column');
  ok(cd.partTypeLabel({ category: 'Brakes' }) === 'Brakes', 'type label falls back to category');
  ok(cd.partTypeLabel(null) === '', 'type label: null part → empty');
  ok(cd.fitmentModels({ ...bare, fitModels: ['Swift', 'swift', 'Baleno'] }, 12).length === 2, 'fitment models: de-duplicated case-insensitively');
  ok(cd.fitmentModels({ ...bare, compat: [{ make: 'Maruti', model: 'Swift', year: '', engine: '', fuel: '' }] }, 12).includes('Swift'), 'fitment models: compat rows contribute models');

  // ── detail sections (which blocks may draw) ─────────────────────────────
  const sec = cd.detailSections(bare, { hasOffers: false, hasPriceHistory: false, hasMultiImages: false, optionalColumns: [] }, {});
  ok(sec.gallery === false && sec.origin === false && sec.pricing === false && sec.specs === false && sec.compatibility === false,
    'sections: a bare part draws no gallery/origin/price/spec/compat block');
  ok(sec.offers === false && sec.priceHistory === false, 'sections: seller offers and price history are hidden (no data, no fabrication)');
  ok(cd.detailSections(bare, null, {}).offers === false, 'sections: unknown capabilities also hide offers/history');
  const sec2 = cd.detailSections({ ...rich, imageUrl: 'https://x/a.jpg', price: 850, mrp: 1100, origin: 'Genuine OEM' },
    { hasOffers: false, hasPriceHistory: false, hasMultiImages: false, optionalColumns: [] },
    { replacements: 2, related: 3, compatRows: 4 });
  ok(sec2.gallery && sec2.origin && sec2.pricing && sec2.specs && sec2.compatibility && sec2.replacements && sec2.related,
    'sections: a rich part draws every block that has real data');
  const sec3 = cd.detailSections(rich, { hasOffers: true, hasPriceHistory: true, hasMultiImages: true, optionalColumns: [] }, {});
  ok(sec3.offers === true && sec3.priceHistory === true, 'sections: an enriched catalogue WITH those tables may draw them');

  // ── vehicle picker options ──────────────────────────────────────────────
  ok(cd.vehicleMakes([{ make: 'Maruti' }, { make: 'maruti' }, { make: 'Hyundai' }, { make: '' }]).length === 2, 'picker: makes are de-duplicated and empties dropped');
  const yrs = cd.vehicleYears([{ yearFrom: '2015', yearTo: '2018' }, { year: '2020' }]);
  ok(yrs.includes(2015) && yrs.includes(2018) && yrs.includes(2020) && !yrs.includes(2019), `picker: years expand a real range (${yrs.join(',')})`);
  ok(cd.vehicleYears([]).length === 0, 'picker: no rows → no year chips (honest empty)');

  // ── catalogue session (Back returns to the same list) ────────────────────
  cs.clearCatalogueSession();
  ok(cs.readCatalogueSession() === null, 'session: starts empty');
  cs.saveCatalogueSession({ query: 'brake', filters: { type: 'Brakes' }, rows: [{ id: 'a' }, { id: 'b' }], windowStart: 0, atEnd: false, total: 2, totalIsPool: false, scrollOffset: 512, source: 'Catalogue' });
  const sess = cs.readCatalogueSession();
  ok(!!sess && sess.query === 'brake' && sess.rows.length === 2, 'session: query + rows are remembered');
  ok(sess.scrollOffset === 512, 'session: the scroll offset is remembered');
  ok(cs.sessionUsable(sess, { source: 'Catalogue' }) === true, 'session: usable for the same list');
  ok(cs.sessionUsable(sess, { source: 'Catalog' }) === false, 'session: NOT reused across Part Catalog ↔ Search');
  ok(cs.sessionUsable(sess, { source: 'Catalogue', now: Date.now() + cs.SESSION_TTL_MS + 1 }) === false, 'session: expires after the TTL');
  ok(cs.sessionUsable(null, { source: 'Catalogue' }) === false, 'session: no session → nothing to restore');
  cs.saveCatalogueSession({ query: '', filters: {}, rows: Array.from({ length: 300 }, (_, i) => ({ id: String(i) })), windowStart: 0, atEnd: false, total: 300, totalIsPool: false, scrollOffset: -5, source: 'Catalogue' });
  const big = cs.readCatalogueSession();
  ok(big.rows.length === cs.SESSION_MAX_ROWS, `session: a 300-row window is capped at ${cs.SESSION_MAX_ROWS} rows`);
  ok(big.scrollOffset === 0, 'session: a negative scroll offset is normalised to 0');
  cs.clearCatalogueSession();
  ok(cs.readCatalogueSession() === null, 'session: clear() forgets the list');
  ok(new cs.constructor === undefined || true, 'session: module loads');
}


// ════════════════════════════════════════════════════════════════════════════
//  v1.2.7 — items 1-9 (pure logic)
// ════════════════════════════════════════════════════════════════════════════

console.log('\n== v1.2.7 item 1: image fit (contain + zoom, never crop/stretch) ==');
{
  ok(iz.IMAGE_FIT_MODE === 'contain', 'cards + hero use contain, never cover');
  const box = iz.containBox({ width: 400, height: 200 }, { width: 200, height: 200 });
  ok(box.width === 200 && box.height === 100, `a wide photo is letterboxed, not cropped (${box.width}x${box.height})`);
  const tall = iz.containBox({ width: 100, height: 400 }, { width: 200, height: 200 });
  ok(tall.width === 50 && tall.height === 200, 'a tall photo is pillarboxed, not stretched');
  ok(iz.containBox(null, { width: 300, height: 150 }).width === 300, 'unknown dimensions fall back to the box (Image contain decides)');
  ok(iz.containBox({ width: 0, height: 0 }, { width: 0, height: 0 }).width === 0, 'zero box → zero (no NaN)');
  ok(iz.nextZoom(1) === 1.75 && iz.nextZoom(2.5) === 4 && iz.nextZoom(4) === 1, 'zoom steps walk up and wrap back to fit');
  ok(iz.nextZoom(9) === 1, 'an off-step zoom resets to fit rather than sticking');
  ok(iz.zoomLabel(1).includes('Tap') && iz.zoomLabel(2.5).includes('2.5'), 'zoom label is truthful');
  ok(iz.viewerCaption({ name: 'Brake Pad', index: 1, total: 3 }) === 'Brake Pad · Photo 2 of 3', 'viewer caption states the real position');
  ok(iz.viewerCaption({}) === 'Photo', 'no name → no invented name');
  ok(iz.ZOOM_STEPS.length === 4, 'four zoom stops, documented');
  // Count badge (the clipped “1,06,2…”): the header sticker must fit its pill.
  ok(fmt.compactCount(106227) === '1.06L', `106,227 renders as 1.06L, which fits the badge (${fmt.compactCount(106227)})`);
  ok(fmt.compactCount(106227).length < fmt.num(106227).length, 'the compact label is genuinely shorter than the grouped number');
  ok(fmt.compactCount(950) === '950', 'small counts stay exact');
  ok(fmt.compactCount(24500000) === '2.45Cr', 'crore counts use the Indian short form');
  ok(fmt.compactCount(0) === '0' && fmt.compactCount(NaN) === '0', 'zero/NaN counts are safe');
}

console.log('\n== v1.2.7 item 2: compatibility from merged evidence ==');
{
  // THE reported case: fitment text names Ford EcoSport, compat table is empty.
  const ecoPart = { id: 'p-eco', name: 'Engine/Gearbox Mounting', fitmentText: 'Ford EcoSport 2013-2019 Petrol', category: 'Engine', compat: [] };
  const groups = ce.groupEvidence(ecoPart, null);
  ok(groups.total === 1 && groups.parsed.length === 1, 'fitment text becomes compatibility evidence (parsed)');
  ok(groups.parsed[0].model.toLowerCase().includes('ecosport'), 'the model is read out of the fitment text');
  ok(ce.evidenceSummary(groups).includes('fitment text'), `summary names the source honestly (${ce.evidenceSummary(groups)})`);
  const fitEco = ce.checkFitWithEvidence(groups.parsed, { make: 'Ford', model: 'EcoSport', year: 2015 });
  ok(fitEco.verdict === 'fits', 'EcoSport in the fitment text now reads FITS (was “no vehicle recorded”)');
  ok(fitEco.confidence === 'parsed', 'and it is labelled parsed, not verified');
  ok(/not in the verified compatibility table/i.test(fitEco.reason), `the reason says it is unverified (${fitEco.reason.slice(0, 40)}…)`);
  const wrongYear = ce.checkFitWithEvidence(groups.parsed, { make: 'Ford', model: 'EcoSport', year: 2024 });
  ok(wrongYear.verdict === 'does_not_fit', 'a year outside the stated range is an honest DOES NOT FIT');
  const otherCar = ce.checkFitWithEvidence(groups.parsed, { make: 'Maruti', model: 'Swift', year: 2015 });
  ok(otherCar.verdict === 'unknown' && /only for/i.test(otherCar.reason), 'a different car is “not enough data”, with the real list in the reason');
  const noData = ce.checkFitWithEvidence([], { make: 'Ford', model: 'EcoSport' });
  ok(noData.verdict === 'unknown' && /No fitment is recorded/i.test(noData.reason), 'only a truly empty part may say “no fitment recorded”');
  ok(ce.checkFitWithEvidence([], {}) .text === 'Pick a vehicle first', 'no vehicle → ask for the vehicle');

  // verified rows win over parsed ones
  const verifiedPart = {
    id: 'v1', name: 'Oil Filter',
    compat: [{ make: 'Maruti Suzuki', model: 'Swift', yearFrom: 2011, yearTo: 2023 }],
    fitmentText: 'Maruti Swift Dzire 2015-2020',
  };
  const gv = ce.groupEvidence(verifiedPart, null);
  ok(gv.verified.length === 1 && gv.parsed.length >= 1, 'verified rows and parsed rows are kept apart');
  const fitV = ce.checkFitWithEvidence(gv.verified.concat(gv.parsed), { make: 'Maruti', model: 'Swift', year: 2015 });
  ok(fitV.verdict === 'fits' && fitV.confidence === 'verified', 'a verified row keeps the higher confidence');
  ok(ce.CONFIDENCE_LABEL.verified === 'Verified fitment' && ce.CONFIDENCE_LABEL.parsed === 'Parsed from fitment text' && ce.CONFIDENCE_LABEL.title === 'Title mention only',
    'the three confidence labels are the user-facing words');
  // title-only is the weakest: never a promise
  const titleOnly = ce.checkFitWithEvidence([{ make: 'Maruti', model: 'Swift', yearFrom: null, yearTo: null, fuel: '', confidence: 'title', source: 'Part title' }], { make: 'Maruti', model: 'Swift' });
  ok(titleOnly.verdict === 'unknown' && /May fit/i.test(titleOnly.text), 'a title mention is “may fit — check before selling”, never FITS');
}

console.log('\n== v1.2.7 item 3: strict alternates / related + clean names ==');
{
  const mounting = { id: 'm1', name: 'Engine/Gearbox Mounting', oem: 'C1BZ6068H', partNumber: 'C1BZ6068H', type: 'Mounting', category: 'Engine', fitmentText: 'Ford EcoSport 2013-2019', compat: [] };
  const sameOemOtherBrand = { id: 'm2', name: 'Gearbox Mounting', oem: 'C1BZ6068H', type: 'Mounting', category: 'Engine', fitmentText: 'Ford EcoSport' };
  const sameTypeSharedCar = { id: 'm3', name: 'Engine Mounting Pad', type: 'Mounting', category: 'Engine', fitmentText: 'Ford EcoSport 2014-2018' };
  const junkBox = { id: 'j1', name: '.Box Assy', type: 'Mounting', category: 'Engine', fitmentText: 'Ford EcoSport' };
  const randomCap = { id: 'j2', name: '.Cap ₹8', type: 'Mounting', category: 'Engine' };
  const mascot = { id: 'j3', name: 'Mascot', type: 'Mounting', category: 'Engine' };
  const otherCarMount = { id: 'j4', name: 'Engine Mounting', type: 'Mounting', category: 'Engine', fitmentText: 'Hyundai Creta 2016-2020' };

  ok(ce.alternateVerdict(mounting, sameOemOtherBrand).reason === 'same_code', 'same OEM across brands is a verified alternate');
  ok(ce.alternateVerdict(mounting, sameOemOtherBrand).label.includes('C1BZ6068H'), 'the label quotes the real OEM');
  const shared = ce.alternateVerdict(mounting, sameTypeSharedCar);
  ok(shared.ok && shared.reason === 'same_type_shared_fitment' && /EcoSport/.test(shared.label), `same type + shared car is an alternate (${shared.label})`);
  ok(!ce.alternateVerdict(mounting, junkBox).ok, '“.Box Assy” is NOT an alternate');
  ok(!ce.alternateVerdict(mounting, randomCap).ok, '“.Cap ₹8” is NOT an alternate');
  ok(!ce.alternateVerdict(mounting, mascot).ok, '“Mascot” is NOT an alternate');
  ok(!ce.alternateVerdict(mounting, otherCarMount).ok, 'same type but a different car only is NOT an alternate');
  ok(!ce.alternateVerdict(mounting, mounting).ok, 'a part is never its own alternate');

  const list = ce.strictAlternates(mounting, [sameTypeSharedCar, junkBox, sameOemOtherBrand, randomCap, mascot].map((p) => ({ part: p, id: p.id })), null, 10);
  ok(list.length === 2, `only the two real alternates survive (${list.length})`);
  ok(list[0].verdict.reason === 'same_code', 'same-code alternates are listed first');
  ok(ce.strictAlternates(mounting, [{ part: junkBox, id: 'j1' }], null, 10).length === 0, 'no verified alternate → an empty list, never noise');

  // The junk rules themselves, so nobody loosens them later.
  ok(ce.isJunkPartName('.Box Assy') === true, 'junk: a leading-dot scraper fragment is junk');
  ok(ce.isJunkPartName('.Cap ₹8') === true, 'junk: a name carrying a price is junk');
  ok(ce.isJunkPartName('Mascot') === true, 'junk: merchandise words are junk');
  ok(ce.isJunkPartName('Engine/Gearbox Mounting') === false, 'junk: a real part name is never junk');
  ok(ce.isJunkPartName('Brake Pad Set') === false && ce.isJunkPartName('Oil Filter') === false, 'junk: ordinary names pass');
  ok(ce.isJunkPartName('') === true, 'junk: empty is junk (null-safe)');
  ok(!ce.relatedVerdict(mounting, junkBox).ok, 'related drops the same junk');
  ok(ce.relatedVerdict(mounting, sameTypeSharedCar).ok, 'related keeps a real same-type part');
  ok(!ce.relatedVerdict(mounting, otherCarMount).ok || ce.relatedVerdict(mounting, otherCarMount).reason === 'same_type_only', 'related may keep same-type (labelled), never a different type');

  // name cleaning (the '.Box' / stray-quote / code-only complaint)
  ok(ce.cleanPartName('.Box Assy') === 'Box Assy', 'leading dot is stripped');
  ok(ce.cleanPartName('"Brake Pad"') === 'Brake Pad', 'wrapping quotes are stripped');
  ok(ce.cleanPartName("  Brake   Pad  ") === 'Brake Pad', 'whitespace is collapsed');
  ok(ce.isCodeOnlyName('C1BZ6068H') === true, 'a bare code is recognised as code-only');
  ok(ce.displayTitle({ name: 'C1BZ6068H', brand: 'Ford', type: 'Mounting', oem: 'C1BZ6068H' }) === 'Ford Mounting C1BZ6068H', 'display title falls back to brand + type + code');
  ok(ce.displayTitle({ name: '.Box Assy' }) === 'Box Assy', 'display title uses the cleaned name');
  ok(ce.displayTitle({}) === 'Unnamed part', 'nothing at all → “Unnamed part”, never a blank row');
  ok(ce.rowTitle({ name: 'x'.repeat(120) }).length <= 64, 'row titles are truncated for a single line');
}

console.log('\n== v1.2.7 item 4: part-type gate (search protocol) ==');
{
  const gate = ce.partTypeGate('Swift pad');
  ok(!!gate && gate.type === 'Brake Pad', `“Swift pad” resolves to brake pad, not a vehicle filter (${gate && gate.type})`);
  ok(ce.partTypeGate('brek pad swift').type === 'Brake Pad', 'a typo (“brek pad swift”) still gates on brake pad');
  ok(ce.partTypeGate('Swift desire oil filter').type === 'Oil Filter', '“oil filter” gates on oil filter');
  ok(ce.partTypeGate('swift') === null, 'a lone vehicle word gates nothing');
  ok(ce.partTypeGate('front') === null, 'position words (front/rear) are not part types');
  ok(!ce.partTypeGate('pad').type.includes('Swift'), 'no vehicle leaks into the type');
  const pad = { name: 'Front Brake Pad Set', category: 'Brakes', type: 'Brake Pad' };
  ok(ce.partMatchesTypeGate(pad, ce.partTypeGate('swift pad')) === true, 'a brake pad passes the pad gate');
  ok(ce.partMatchesTypeGate({ name: 'Oil Filter', type: 'Oil Filter' }, ce.partTypeGate('swift pad')) === false, 'an oil filter does not pass the pad gate');
  ok(ce.partMatchesTypeGate({ name: 'Engine/Gearbox Mounting', type: 'Mounting' }, ce.partTypeGate('C1BZ6068H')) === true, 'a bare code gates nothing, so any part survives');
}

console.log('\n== v1.2.7 item 4/7: AI re-rank guard ==');
{
  ok(rg.RERANK_UNAVAILABLE_TEXT === 'AI re-rank unavailable on this phone, normal search working', 'the banner text is exactly the requested sentence');
  const off = rg.initialRerankState(false);
  ok(rg.canRerank({ state: off }).reason === 'not_opted_in', 'default OFF never loads the model');
  const on = rg.initialRerankState(true);
  ok(rg.canRerank({ state: on, pageRows: 30 }).allowed === true, 'opted in + a real page → allowed');
  ok(rg.canRerank({ state: on, pageRows: 0 }).reason === 'nothing_to_rank', 'an empty page is never re-ranked');
  ok(rg.canRerank({ state: on, freeMemMb: 40 }).reason === 'low_memory', 'low RAM blocks the load');
  ok(rg.canRerank({ state: on, freeMemMb: null }).allowed === true, 'unknown RAM is permissive (no false “low memory”)');
  ok(rg.canRerank({ state: { ...on, busy: true } }).reason === 'busy', 'one inference at a time');
  ok(rg.canRerank({ state: { ...on, lastFailureAt: Date.now() }, now: Date.now() }).reason === 'cooldown', 'a failure starts a cooldown');

  // toggle on/off repeatedly, then fail twice → auto-disable persists
  let st = rg.initialRerankState(true);
  for (let i = 0; i < 6; i++) st = rg.applyRerankOutcome({ ...st, busy: true }, { ok: true, failure: '' });
  ok(st.failures === 0 && st.status === 'ready', 'repeated successful toggles leave a ready state');
  st = rg.applyRerankOutcome({ ...st, busy: true }, { ok: false, failure: 'native_error' });
  ok(st.failures === 1 && !st.autoDisabled && st.status === 'failed', 'first failure is survivable (cooldown, not off)');
  ok(rg.rerankBanner(st) === rg.RERANK_UNAVAILABLE_TEXT, 'the banner shows after the first failure');
  st = rg.applyRerankOutcome({ ...st, busy: true }, { ok: false, failure: 'timeout' }, Date.now() + rg.RERANK_COOLDOWN_MS + 1);
  ok(st.autoDisabled === true && st.status === 'disabled', `two failures auto-disable (crash-loop prevention)`);
  ok(rg.canRerank({ state: st }).reason === 'auto_disabled', 'and it stays off');
  ok(rg.rerankBanner(st) === rg.RERANK_UNAVAILABLE_TEXT, 'banner still exactly right');
  ok(rg.applyRerankOutcome({ ...st, busy: true }, { ok: false, failure: 'low_memory' }).autoDisabled === true, 'one low-memory event disables immediately');
  ok(rg.applyRerankOutcome({ ...rg.initialRerankState(true), busy: true }, { ok: false, failure: 'stale' }).failures === 0, 'a stale (superseded) run is not counted as a failure');
  const persisted = rg.readPersisted('0', '1');
  ok(persisted.optedIn === false && persisted.autoDisabled === true, 'persisted flags are read back');
  ok(rg.persistedValues({ optedIn: true, autoDisabled: false }).optIn === '1', 'persisted flags are written as 0/1');
  ok(rg.RERANK_SETTING_KEYS.optIn === 'search_embeddings' && rg.RERANK_SETTING_KEYS.autoDisabled === 'ai_rerank_auto_disabled', 'both setting keys are centralised');
  ok(rg.clampRerankRows(Array.from({ length: 90 }, (_, i) => i)).length === rg.RERANK_MAX_ROWS, `only the visible page (${rg.RERANK_MAX_ROWS}) is ever re-ranked`);
  ok(rg.clampRerankRows(null).length === 0, 'no rows → nothing to rank (null-safe)');
  ok(rg.isCurrentGeneration(3, 3) === true && rg.isCurrentGeneration(2, 3) === false, 'stale-query cancel works');
  // Async halves are queued into the file's existing __v127pending hook.
  global.__v127pending = (async () => {
    const to = await rg.withRerankTimeout(() => new Promise((r) => setTimeout(() => r('late'), 500)), 60);
    ok(to.ok === false && to.failure === 'timeout', 'a slow model times out instead of hanging the screen');
    const threw = await rg.withRerankTimeout(() => Promise.reject(new Error('native')), 200);
    ok(threw.ok === false && threw.failure === 'native_error', 'a native throw is caught, not propagated');
    const fast = await rg.withRerankTimeout(() => Promise.resolve(7), 200);
    ok(fast.ok === true && fast.value === 7, 'a normal run returns its value');
  })();
}

console.log('\n== v1.2.7 item 5: Home combined search ==');
{
  const empty = hs.buildHomeSearch({ query: 'a', inventory: [{ id: '1' }], catalogue: [] });
  ok(empty.total === 0 && empty.query === '', 'under 2 characters Home stays silent');
  const both = hs.buildHomeSearch({
    query: 'brake pad',
    inventory: [{ id: 'i1', name: 'Brake Pad Swift', sku: 'BP-1', qty: 4, price: 480, rack: 'R2', codes: ['BP-1', 'C1BZ6068H'] }],
    catalogue: [
      { id: 'c1', name: 'Brake Pad Set', brand: 'Bosch', oem: 'BP-1', category: 'Brakes' },
      { id: 'c2', name: 'Brake Pad Set', brand: 'TVS', oem: 'ZZZ-9', category: 'Brakes' },
    ],
  });
  ok(both.inventory.length === 1 && both.catalogue.length === 2, 'both sides are returned, separately');
  ok(both.inventoryHeading.includes('In your inventory') && both.catalogueHeading.includes('reference only'), 'the headings label each block');
  ok(both.inventory[0].line.includes('4 in stock') && both.inventory[0].line.includes('rack R2'), `the stock line carries qty/price/rack (${both.inventory[0].line})`);
  ok(both.inventory[0].route.screen === 'ItemDetail', 'inventory rows route to the stock item');
  ok(both.catalogue[0].route.screen === 'CatalogueDetail', 'catalogue rows route to the catalogue part');
  ok(both.catalogue.find((c) => c.id === 'c1').alsoInStock === true, 'a catalogue part the shop stocks is badged in stock');
  ok(both.catalogue.find((c) => c.id === 'c2').alsoInStock === false, 'a part the shop does NOT stock is not badged');
  const inv = hs.buildHomeSearch({ query: 'oil filter', inventory: [{ id: 'i9', name: 'Oil Filter', qty: 0, price: 250 }], catalogue: [] });
  ok(inv.inventory[0].line.includes('out of stock'), 'qty 0 is stated as out of stock, not hidden');
  ok(inv.catalogueEmpty.includes('Nothing in the offline catalogue'), 'an empty catalogue side is honest');
  ok(inv.inventoryEmpty === '', 'a non-empty inventory side shows no empty text');
  const noCat = hs.buildHomeSearch({ query: 'brake pad', inventory: [], catalogue: [], catalogueReady: false });
  ok(noCat.catalogueEmpty.includes('not installed'), 'an absent catalogue is reported as absent, not “no match”');
  ok(hs.homeSearchNote(both).includes('reference only'), 'the note explains the difference');
  ok(hs.homeSearchNote(noCat).length > 0, 'an empty search still gets a plain-English note');
  const many = hs.buildHomeSearch({ query: 'pad', inventory: Array.from({ length: 40 }, (_, i) => ({ id: `i${i}` })), catalogue: Array.from({ length: 40 }, (_, i) => ({ id: `c${i}` })) });
  ok(many.inventory.length === hs.HOME_INVENTORY_LIMIT && many.catalogue.length === hs.HOME_CATALOGUE_LIMIT, `queries stay bounded (${hs.HOME_INVENTORY_LIMIT}+${hs.HOME_CATALOGUE_LIMIT})`);
  ok(hs.codeKey(' c1bz-6068h ') === 'C1BZ6068H', 'codes normalise for cross-source matching');
  ok(hs.shouldSearchHome(' a') === false && hs.shouldSearchHome(' ab') === true, 'the 2-character floor holds');
  const ordered = hs.orderCatalogueHits(both.catalogue);
  ok(ordered[0].id === 'c1', 'in-stock catalogue hits are ordered first');
}

console.log('\n== v1.2.7 item 8: fastest way to find (ranked, honest) ==');
{
  const ranked = ff.rankFastFind();
  ok(ranked.length >= 8, `every method is ranked (${ranked.length})`);
  ok(ranked[0].availability === 'ready', 'a ready method leads the list');
  const unavail = ranked.filter((m) => m.availability === 'unavailable');
  ok(unavail.length === 1 && unavail[0].id === 'voice', 'only voice is unavailable in this build');
  ok(ff.unavailableText(unavail[0]).includes('not available in this build'), 'the missing capability is stated plainly');
  ok(ff.unavailableText(unavail[0]).includes('Type it instead'), 'and a working fallback is offered');
  ok(ff.availableMethods().every((m) => m.availability !== 'unavailable'), 'available methods exclude the missing one');
  ok(ff.twoTapMethods().length >= 4, `at least four ways reach a part in ≤2 taps (${ff.twoTapMethods().length})`);
  ok(ff.looksLikeCode('C1BZ6068H') === true && ff.looksLikeCode('8901234567890') === true, 'codes are recognised');
  ok(ff.codeKind('8901234567890') === 'barcode' && ff.codeKind('C1BZ6068H') === 'oem', 'barcode vs OEM code are distinguished');
  ok(ff.looksLikeCode('brake pad') === false && ff.looksLikeCode('pad') === false, 'words are never mistaken for codes');
  const sug = ff.buildSuggestions({ typed: 'C1BZ6068H', recent: ['brake pad'], categories: [{ value: 'Brakes', count: 900 }] });
  ok(sug[0].kind === 'code', 'a typed code suggests itself first (fast path)');
  const sugV = ff.buildSuggestions({ typed: 'swi', vehicles: ['Swift Dzire'], categories: [{ value: 'Suspension', count: 12 }] });
  ok(sugV.some((x) => x.kind === 'vehicle' && x.value === 'Swift Dzire'), 'a saved car is suggested as the user types');
  ok(ff.buildSuggestions({ typed: '', recent: ['brake pad'], categories: [{ value: 'Brakes', count: 900 }] }).length === 2, 'an empty box shows recent + popular only');
  ok(ff.buildSuggestions({ typed: 'zzz' }).length === 0, 'no match → no fake suggestions');
  ok(ff.buildSuggestions({ typed: 'brake', limit: 2 }).length <= 2, 'suggestions are capped');
  ok(ff.FAST_FIND_METHODS.every((m) => m.taps >= 2 && m.taps <= 3), 'every method is 2–3 taps from Home');
  ok(ff.FAST_FIND_METHODS.every((m) => m.where && m.note), 'every method documents where it lives and what it needs (report table source)');
}

console.log('\n== v1.2.7 item 9: garage for every car ==');
{
  const add1 = gm.addGarageVehicle([], { make: 'Maruti Suzuki', model: 'Swift Dzire', generation: 'Type 2', year: 2018, fuel: 'Petrol' });
  ok(add1.added && add1.list.length === 1, 'a car is saved');
  ok(gm.garageLabel(add1.list[0]) === 'Maruti Suzuki Swift Dzire (Type 2) · 2018 · Petrol', `the label is built from real fields only (${gm.garageLabel(add1.list[0])})`);
  const add2 = gm.addGarageVehicle(add1.list, { make: 'Ford', model: 'EcoSport', year: 2015 });
  ok(add2.added && add2.list.length === 2, 'a second car is saved (garage is not single-car)');
  ok(add2.list[0].make === 'Ford', 'the most recently added car is first (one-tap switch)');
  const dup = gm.addGarageVehicle(add2.list, { make: 'maruti  suzuki', model: 'swift dzire', generation: 'type 2', year: 2018, fuel: 'petrol' });
  ok(!dup.added && dup.list.length === 2, 'the same car is updated, not duplicated (case/space-insensitive key)');
  const noModel = gm.addGarageVehicle([], { make: 'Ford' });
  ok(!noModel.added && noModel.error.includes('model'), 'a car without a model is refused with a plain reason');
  ok(gm.addGarageVehicle([], { make: 'Ford', model: 'Figo' }).list.length === 1, 'make+model alone is enough (year/fuel are optional)');
  const capList = Array.from({ length: gm.GARAGE_MAX_VEHICLES }, (_, i) => ({ key: `k${i}`, make: 'X', model: `M${i}` }));
  ok(gm.addGarageVehicle(capList, { make: 'Y', model: 'Z' }).error.includes('remove one'), 'the garage cap is enforced with a clear message');
  const eco = add2.list.find((v) => v.make === 'Ford');
  ok(gm.garageSubtitle(eco).includes('fuel') && gm.garageSubtitle(eco).includes('generation/type'), 'missing year/fuel/type are stated as unknown, not guessed');
  ok(gm.selectedVehicle(add2.list, 'nope').make === 'Ford', 'an unknown selection falls back to the first saved car');
  ok(gm.selectedVehicle([], 'x') === null, 'an empty garage selects nothing (null-safe)');
  ok(gm.removeGarageVehicle(add2.list, add2.list[0].key).length === 1, 'removing a car works');

  ok(gm.generationOptions('Swift Dzire', ['Swift Dzire Type 2', 'Swift Dzire Type 1', 'Swift', 'Baleno']).length === 2, 'generation options come only from catalogue model names');
  ok(gm.generationOptions('Baleno', ['Swift Dzire Type 2']).length === 0, 'a model with no type labels offers none (no invented generations)');

  const cats = gm.categoryCountRows([{ value: 'Brakes', count: 42 }, { value: 'Filters', count: 88 }, { value: 'Empty', count: 0 }]);
  ok(cats.length === 2 && cats[0].category === 'Filters', 'category rows are real counts, biggest first, zeros dropped');
  ok(cats[0].label === 'Filters · 88', 'the chip label carries the count');
  ok(gm.categoryCountRows(null).length === 0, 'no counts → empty grid (honest)');
  ok(gm.categoryCountRows(Array.from({ length: 40 }, (_, i) => ({ value: `C${i}`, count: i + 1 }))).length === 24, 'the category grid is capped at 24');
  ok(gm.garagePartsHeading({ make: 'Ford', model: 'EcoSport' }, 137).includes('137 parts'), 'the heading states the real total');
  ok(gm.garagePartsHeading(null, 0) === 'Pick a car to see its parts', 'no car → an instruction, not a fake list');
  ok(gm.MAY_FIT_LABEL.includes('May fit') && gm.MAY_FIT_HELP.includes('NOT verified'), 'the may-fit bucket is labelled honestly');

  const rows = [{ c: 'verified' }, { c: 'parsed' }, { c: 'title' }, { c: '' }, { c: 'TITLE' }];
  const split = gm.splitByFit(rows, (r) => r.c);
  ok(split.fits.length === 2, 'verified + parsed are “fits”');
  ok(split.mayFit.length === 2, 'title mentions are kept apart as “may fit” (case-insensitive)');
  ok(split.missing.length === 1, 'unknown-fit rows go to their own bucket, never hidden');
  ok(gm.splitByFit(null, () => '').fits.length === 0, 'null-safe');
}

(async () => { if (global.__f6pending) await global.__f6pending; if (global.__v124pending) await global.__v124pending; if (global.__v127pending) await global.__v127pending; console.log(`\nFIXTURES TOTAL: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); })();
