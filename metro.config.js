const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

config.resolver.assetExts = [...config.resolver.assetExts.filter(e => e !== 'wasm'), 'wasm'];
config.resolver.sourceExts = [...config.resolver.sourceExts];

// Ensure wasm can be loaded for expo-sqlite web
config.transformer = {
  ...config.transformer,
  asyncRequireModulePath: config.transformer?.asyncRequireModulePath,
};

module.exports = config;
