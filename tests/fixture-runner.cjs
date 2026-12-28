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
  `npx tsc src/linkparse.ts src/bulkparse.ts src/format.ts --ignoreConfig --outDir "${buildDir}" --module commonjs --target es2020 --moduleResolution bundler --esModuleInterop --skipLibCheck`,
  { cwd: root, stdio: 'pipe' },
);
const lp = require(path.join(buildDir, 'linkparse.js'));
const bp = require(path.join(buildDir, 'bulkparse.js'));
const fmt = require(path.join(buildDir, 'format.js'));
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

console.log(`\nFIXTURES TOTAL: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
