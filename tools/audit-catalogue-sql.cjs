#!/usr/bin/env node
// ── Catalogue SQL audit (v1.2.5 crash-fix proof) ─────────────────────────────
// Reads src/catalogue.ts (the only module that queries the 106k-row reference
// catalogue) and classifies every statement that reads `parts` rows:
//
//   COUNT     — a scalar count, bounded by definition
//   AGGREGATE — GROUP BY / DISTINCT roll-up (one row per distinct value)
//   LIMIT     — a row-returning statement that carries LIMIT (and OFFSET)
//   UNBOUNDED — a row-returning statement with no bound  ← must be 0
//
// Usage: node tools/audit-catalogue-sql.cjs   (exit 0 = clean)
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'src', 'catalogue.ts');
const lines = fs.readFileSync(file, 'utf8').split('\n');

let statements = 0;
let unbounded = 0;
const report = [];

lines.forEach((line, i) => {
  const trimmed = line.trim();
  // Skip comment-only lines: they are documentation, not SQL.
  if (!/FROM\s+parts/i.test(line)) return;
  if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
  // Join the surrounding statement so multi-line SQL is judged as a whole.
  const window = lines.slice(i, i + 6).join(' ');
  const isCount = /COUNT\(\*\)/i.test(window);
  const isAggregate = /GROUP\s+BY|SELECT\s+DISTINCT/i.test(window);
  const hasLimit = /\bLIMIT\b/i.test(window);
  const verdict = hasLimit ? 'LIMIT' : isCount ? 'COUNT' : isAggregate ? 'AGGREGATE' : 'UNBOUNDED';
  statements += 1;
  if (verdict === 'UNBOUNDED') unbounded += 1;
  report.push(`${String(i + 1).padStart(5)}  ${verdict.padEnd(10)}  ${trimmed.slice(0, 96)}`);
});

console.log(report.join('\n'));
console.log(`\nparts-reading statements audited: ${statements} · unbounded: ${unbounded}`);
if (unbounded > 0) {
  console.error('FAIL: an unbounded catalogue query would load the whole table on a phone.');
  process.exit(1);
}
console.log('OK: every catalogue read is a COUNT, an aggregate, or a LIMITed page.');
