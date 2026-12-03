import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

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
