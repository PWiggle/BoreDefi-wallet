import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const { transformSync } = createRequire(import.meta.url)('@babel/core') as {
  transformSync: (code: string, opts: Record<string, unknown>) => { code?: string } | null;
};

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

/** Strings that must live only in proof-mode modules so Metro can drop them from store builds. */
const PROOF_ONLY = [
  'Post-quantum proof (test build)',
  'Proof screens (test build)',
  'Post-quantum proof',
  'Proof fixture (not a real request).',
  'Unlimited token approval',
  'setApprovalForAll (all NFTs)',
  'Phishing look-alike site',
  '[PQPROOF]',
  'Drainer shield verdicts',
  'proof passphrase one',
  'Runs on this device with a throwaway wallet',
];

test('production entry points do not statically import proof screens or embed proof-only copy', () => {
  const app = read('../../App.tsx');
  const settings = read('../screens/SettingsScreen.tsx');
  assert.doesNotMatch(app, /import \{ ProofPqScreen /);
  assert.doesNotMatch(app, /import \{ ProofScreen /);
  assert.doesNotMatch(settings, /import \{ PROOF_MODE /);
  assert.match(app, /process\.env\.EXPO_PUBLIC_PROOF_MODE !== '1'/);
  assert.match(app, /require\('\.\/src\/screens\/ProofPqScreen'\)/);
  assert.match(settings, /process\.env\.EXPO_PUBLIC_PROOF_MODE !== '1'/);
  assert.match(settings, /require\('\.\/ProofSettingsRows'\)/);
  for (const s of PROOF_ONLY) {
    assert.ok(!app.includes(s), `App.tsx must not contain ${s}`);
    assert.ok(!settings.includes(s), `SettingsScreen.tsx must not contain ${s}`);
  }
  const rows = read('../screens/ProofSettingsRows.tsx');
  assert.match(rows, /Post-quantum proof \(test build\)/);
  assert.match(rows, /Proof screens \(test build\)/);
});

test('babel and metro compile proof screens out when EXPO_PUBLIC_PROOF_MODE is not 1', () => {
  const babel = read('../../babel.config.js');
  const metro = read('../../metro.config.js');
  const plugin = read('../../scripts/babel-plugin-proof-mode-dce.js');
  const stub = read('./proof-stub.ts');
  assert.match(babel, /api\.cache\.using/);
  assert.match(babel, /EXPO_PUBLIC_PROOF_MODE/);
  assert.match(babel, /babel-plugin-proof-mode-dce/);
  assert.match(metro, /proof-stub/);
  assert.match(metro, /EXPO_PUBLIC_PROOF_MODE !== '1'/);
  assert.match(plugin, /proof-mode-dce/);
  for (const s of PROOF_ONLY) {
    assert.ok(!stub.includes(s), `proof-stub must not contain ${s}`);
  }
});

const SNIPPET = `
function ProofStackScreens() {
  if (process.env.EXPO_PUBLIC_PROOF_MODE !== '1') {
    return null;
  }
  const { ProofPqScreen } = require('./src/screens/ProofPqScreen');
  const { ProofScreen } = require('./src/screens/ProofScreen');
  return ProofPqScreen;
}
`;

test('babel proof-mode DCE drops proof requires when the env is not 1', () => {
  const plugin = new URL('../../scripts/babel-plugin-proof-mode-dce.js', import.meta.url).pathname;
  const out = transformSync(SNIPPET, {
    filename: 'App.tsx',
    babelrc: false,
    configFile: false,
    plugins: [[plugin, { proofOn: false }]],
  });
  const code = out?.code ?? '';
  assert.match(code, /return null/);
  assert.doesNotMatch(code, /ProofPqScreen/);
  assert.doesNotMatch(code, /ProofScreen/);
  assert.doesNotMatch(code, /require\(/);
});

test('babel proof-mode DCE keeps proof requires when the env is 1', () => {
  const plugin = new URL('../../scripts/babel-plugin-proof-mode-dce.js', import.meta.url).pathname;
  const out = transformSync(SNIPPET, {
    filename: 'App.tsx',
    babelrc: false,
    configFile: false,
    plugins: [[plugin, { proofOn: true }]],
  });
  const code = out?.code ?? '';
  assert.match(code, /require\(['"]\.\/src\/screens\/ProofPqScreen['"]\)/);
  assert.match(code, /require\(['"]\.\/src\/screens\/ProofScreen['"]\)/);
  assert.doesNotMatch(code, /process\.env\.EXPO_PUBLIC_PROOF_MODE/);
});

test('regression: the proof gate is an inline function call, never a custom component inside the navigator (build 34 crashed on unlock)', () => {
  const app = read('../../App.tsx');
  assert.doesNotMatch(app, /<ProofStackScreens/);
  assert.match(app, /\{proofStackScreens\(MainStack\)\}/);
});
