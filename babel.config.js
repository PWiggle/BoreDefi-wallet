module.exports = function (api) {
  // Cache must vary with proof mode so a test APK transform is never reused for store builds.
  api.cache.using(() => (process.env.EXPO_PUBLIC_PROOF_MODE === '1' ? '1' : '0'));
  return {
    plugins: ['./scripts/babel-plugin-proof-mode-dce.js'],
    presets: [['babel-preset-expo', { unstable_transformImportMeta: true }]],
  };
};
