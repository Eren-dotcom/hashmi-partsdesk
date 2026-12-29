// Metro config — Hashmi v1.2.0
// The bundled offline catalogue ships as assets/catalogue.db.gz (gzip'd
// SQLite). Metro's default assetExts do not include 'gz'/'db', so register
// them here or the asset import in src/catalogue.ts fails to bundle.
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
// v1.2.1+ Feature 6: 'onnx' (MiniLM model) + 'bin' (vector sidecar) so the
// asset requires in src/embeddingSearch.ts bundle. Placeholders ship in
// assets/embeddings/; the fetch/generate scripts replace them.
config.resolver.assetExts = [...config.resolver.assetExts, 'gz', 'db', 'onnx', 'bin', 'txt'];
module.exports = config;
