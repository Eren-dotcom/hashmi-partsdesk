// Config plugin: ship arm64-v8a only (every Android phone sold new in India
// for years is arm64). This drops the ~30-40% of native .so size that 32-bit
// + x86 slices would otherwise add to the APK/AAB. The production AAB from
// eas.json already delivers per-ABI splits; this additionally keeps direct
// APK builds arm64-only. Idempotent; leaves a kotlin-DSL template untouched
// rather than guessing (no silent misconfiguration).
const { withAppBuildGradle } = require('expo/config-plugins');

function withArm64Only(config) {
  return withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults.language !== 'groovy') return cfg;
    let gradle = cfg.modResults.contents;
    if (gradle.includes('abiFilters')) return cfg;
    gradle = gradle.replace(
      /defaultConfig\s*\{/,
      (m) => `${m}\n        ndk { abiFilters "arm64-v8a" }`,
    );
    cfg.modResults.contents = gradle;
    return cfg;
  });
}

module.exports = withArm64Only;
