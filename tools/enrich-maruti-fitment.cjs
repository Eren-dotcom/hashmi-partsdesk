// ── Maruti fitment enrichment (offline, deterministic, re-runnable) ──────────
// Reads data/maruti-staged-import.json and writes data/maruti-fitment-coverage.json:
// the honest coverage roll-up (rows with make, rows with model, models, years,
// fuels, provenance/confidence labels). It never invents fitment and never
// rewrites the staged import.
//   node tools/enrich-maruti-fitment.cjs
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.join(__dirname, '..');
const buildDir = path.join(root, 'tests', '.build-fitment');
fs.rmSync(buildDir, { recursive: true, force: true });
execSync(
  `npx tsc src/fitment.ts --ignoreConfig --outDir "${buildDir}" --module commonjs --target es2020 --moduleResolution bundler --esModuleInterop --skipLibCheck`,
  { cwd: root, stdio: 'pipe' },
);
const fit = require(path.join(buildDir, 'fitment.js'));

const srcPath = path.join(root, 'data', 'maruti-staged-import.json');
const staged = JSON.parse(fs.readFileSync(srcPath, 'utf8'));
const rows = fit.stagedRowsFromJson(staged);
const coverage = fit.buildMarutiCoverage(rows);
const modelCov = fit.stagedModelCoverage(rows);

const out = {
  generatedAt: new Date().toISOString(),
  generatedBy: 'tools/enrich-maruti-fitment.cjs',
  source: 'data/maruti-staged-import.json',
  sourceRows: rows.length,
  provenance: 'staged-import',
  confidence: 'unconfirmed',
  note:
    'Make-level fitment is certain for every staged row (it is a Maruti Genuine Parts listing). '
    + 'Model-level fitment exists only where the staged row carries a model; rows without a model '
    + 'are left unconfirmed and are never guessed from the part name at import time.',
  counts: {
    rows: coverage.rows,
    rowsWithMake: modelCov.withMake,
    rowsWithModel: modelCov.withModel,
    rowsWithYear: modelCov.withYear,
    rowsWithFitment: coverage.rowsWithFitment,
    rowsWithoutFitment: coverage.rowsWithoutFitment,
    modelFitmentCoverage: coverage.modelFitmentCoverage,
    anyFitmentCoverage: coverage.fitmentCoverage,
    distinctModels: modelCov.models.length,
  },
  models: modelCov.models,
  modelDetail: coverage.models,
};
fs.writeFileSync(path.join(root, 'data', 'maruti-fitment-coverage.json'), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out.counts, null, 2));
console.log('models:', modelCov.models.join(', '));
