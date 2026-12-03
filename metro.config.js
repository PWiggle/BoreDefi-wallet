const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
config.resolver.unstable_enablePackageExports = true;

// Belt-and-suspenders: if a proof screen is still required, resolve it to an
// empty stub so fixture strings cannot enter a store bundle.
const PROOF_FILENAMES = new Set(['ProofPqScreen', 'ProofScreen', 'ProofSettingsRows']);
const proofStub = path.resolve(__dirname, 'src/wallet/proof-stub.ts');

if (process.env.EXPO_PUBLIC_PROOF_MODE !== '1') {
  const upstream = config.resolver.resolveRequest;
  config.resolver.resolveRequest = (context, moduleName, platform) => {
    const base = path.basename(moduleName, path.extname(moduleName));
    if (PROOF_FILENAMES.has(base)) {
      return { type: 'sourceFile', filePath: proofStub };
    }
    if (upstream) {
      return upstream(context, moduleName, platform);
    }
    return context.resolveRequest(context, moduleName, platform);
  };
}

module.exports = config;
