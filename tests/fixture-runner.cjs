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
  `npx tsc src/linkparse.ts src/bulkparse.ts src/format.ts src/semantic.ts src/features.ts src/boot.ts --ignoreConfig --outDir "${buildDir}" --module commonjs --target es2020 --moduleResolution bundler --esModuleInterop --skipLibCheck`,
  { cwd: root, stdio: 'pipe' },
);
const lp = require(path.join(buildDir, 'linkparse.js'));
const bp = require(path.join(buildDir, 'bulkparse.js'));
const fmt = require(path.join(buildDir, 'format.js'));
const semi = require(path.join(buildDir, 'semantic.js'));
const feat = require(path.join(buildDir, 'features.js'));
const boot = require(path.join(buildDir, 'boot.js'));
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
  ok(!semi.partMatchesYearFilter(mkf({}), { yearFrom: 2018, yearTo: 2018 }), 'no year info anywhere = no year match');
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
  const c2 = feat.chooseOcrSource({ mlkitText: '', mlkitSource: null, cloudText: 'INVOICE TEXT HERE WITH LINES', cloudAttempted: true });
  ok(c2.source === 'cloud' && c2.usedCloudFallback, 'choice: empty ML Kit → labelled cloud fallback');
  const c3 = feat.chooseOcrSource({ mlkitText: null, mlkitSource: null, cloudText: 'INVOICE TEXT HERE WITH LINES', cloudAttempted: true });
  ok(c3.source === 'cloud', 'choice: ML Kit unavailable → cloud');
  const c4 = feat.chooseOcrSource({ mlkitText: 'x9', mlkitSource: 'mlkit-latin', cloudText: null, cloudAttempted: true });
  ok(c4.source === 'mlkit-latin' && c4.text === 'x9', 'choice: thin ML Kit kept (labelled) when cloud fails');
  const c5 = feat.chooseOcrSource({ mlkitText: 'ब्रेक पैड BP-1001 असली', mlkitSource: 'mlkit-devanagari', cloudText: null, cloudAttempted: false });
  ok(c5.source === 'mlkit-devanagari', 'choice: Devanagari ML Kit source preserved');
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

console.log(`\nFIXTURES TOTAL: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
