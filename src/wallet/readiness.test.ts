import assert from 'node:assert/strict';
import test from 'node:test';

import { assessReadiness, READINESS_FOOTER } from './readiness';
import { encryptVault, encryptVaultPq } from './vault-crypto';
import { memoryVaultStore } from './vault-memory-store';
import { createVault } from './vault-session';

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const A = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const FAST = { N: 2 ** 14, r: 8, p: 1 };
/** Current (v4) vault. Since the 2026-12-04 audit only v4 counts as fully protected storage. */
const v4 = () => createVault(memoryVaultStore(), PHRASE, A, '135790', FAST);

test('fully protected, never-sent EVM address scores 100; Solana is info and not scored', async () => {
  const { vault } = await v4();
  const r = assessReadiness({ vault, splitBackupAt: 1, evmNonces: { 1: 0, 8453: 0 }, solanaUsed: true });
  assert.equal(r.score, 100);
  const sol = r.items.find((i) => i.id === 'solana')!;
  assert.equal(sol.status, 'info');
  assert.equal(sol.max, 0);
  assert.match(sol.detail, /public key itself/);
});

test('v2 vault, no backup, exposed EVM key scores 0 and lists steps', async () => {
  const { vault } = await encryptVault(PHRASE, A, '135790', 2000);
  const r = assessReadiness({ vault, splitBackupAt: null, evmNonces: { 1: 5, 10: 0 } });
  assert.equal(r.score, 0);
  assert.ok(r.steps.length >= 3);
  assert.match(r.items.find((i) => i.id === 'evm')!.detail, /seen on 1 chain/);
});

test('unreadable RPC is info, not a penalty claim; honesty text always present', () => {
  const r = assessReadiness({ vault: null, splitBackupAt: 1, evmNonces: { 1: null } });
  assert.equal(r.items.find((i) => i.id === 'evm')!.status, 'info');
  assert.match(r.honesty, /still need network upgrades/);
  assert.ok(!/unhackable|quantum-proof/i.test(JSON.stringify(r)));
});

test('bitcoin: coins on an exposed/reused address lower the score and add a move step; clean wallet scores 100', async () => {
  const { vault } = await v4();
  const clean = assessReadiness({ vault, splitBackupAt: 1, evmNonces: { 1: 0 }, btc: { balance: 5n, reusedAddresses: 0, exposedAddresses: 0, fundsOnExposed: 0n, addressesToMove: [] } });
  assert.equal(clean.score, 100);
  const risky = assessReadiness({ vault, splitBackupAt: 1, evmNonces: { 1: 0 }, btc: { balance: 9n, reusedAddresses: 1, exposedAddresses: 1, fundsOnExposed: 9n, addressesToMove: ['bc1qx'] } });
  assert.equal(risky.score, 90);
  assert.ok(risky.steps.some((s) => /fresh address/.test(s)));
  assert.equal(assessReadiness({ vault, splitBackupAt: 1, evmNonces: { 1: 0 }, btc: null }).items.find((i) => i.id === 'btc')!.status, 'info');
});

test('v3 (1.0.11 PQ layer) is no longer scored as protected: it asks for one PIN unlock to upgrade', async () => {
  const { vault } = await encryptVaultPq(PHRASE, A, '135790', 2000);
  const r = assessReadiness({ vault, splitBackupAt: 1, evmNonces: { 1: 0 } });
  const item = r.items.find((i) => i.id === 'vault')!;
  assert.equal(item.status, 'attention');
  assert.equal(item.points, 0);
  assert.ok(r.steps.some((s) => /PIN once/.test(s)));
});

test('v4 vault wording names the three locks; never "first", "unhackable" or "quantum-proof"', async () => {
  const { vault } = await v4();
  const r = assessReadiness({ vault, splitBackupAt: 1, splitBackupVersion: 2, evmNonces: { 1: 0 } });
  assert.match(r.items.find((i) => i.id === 'vault')!.detail, /PIN, a secret kept in this phone's secure hardware, and a post-quantum key/);
  assert.match(READINESS_FOOTER, /quantum-ready multi-chain wallet/);
  for (const text of [JSON.stringify(r), READINESS_FOOTER]) {
    assert.doesNotMatch(text, /(the|one of the) first (quantum|wallet|mobile)|unhackable|quantum-proof/i);
  }
});

test('an old-format (v1) split backup is flagged: make a new one and delete the old file', async () => {
  const { vault } = await v4();
  const r = assessReadiness({ vault, splitBackupAt: 1, splitBackupVersion: 1, evmNonces: { 1: 0 } });
  const b = r.items.find((i) => i.id === 'backup')!;
  assert.equal(b.status, 'attention');
  assert.equal(b.points, 0);
  assert.match(b.detail, /old format/);
  assert.ok(r.steps.some((s) => /delete the old backup file/.test(s)));
  const ok = assessReadiness({ vault, splitBackupAt: 1, splitBackupVersion: 2, evmNonces: { 1: 0 } });
  assert.match(ok.items.find((i) => i.id === 'backup')!.detail, /backup file alone, or with just one share, cannot open your wallet/);
});

test('readiness screen footer uses the shared quantum-ready wording, not "one of the first"', () => {
  const screen = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'screens', 'ReadinessScreen.tsx'), 'utf8') as string;
  assert.match(screen, /READINESS_FOOTER/);
  assert.doesNotMatch(screen, /one of the first/);
});
