// Metro config — Hashmi v1.2.0
// The bundled offline catalogue ships as assets/catalogue.db.gz (gzip'd
// SQLite). Metro's default assetExts do not include 'gz'/'db', so register
// them here or the asset import in src/catalogue.ts fails to bundle.
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
config.resolver.assetExts = [...config.resolver.assetExts, 'gz', 'db'];
module.exports = config;
