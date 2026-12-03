import assert from 'node:assert/strict';
import test from 'node:test';

import { assessReadiness } from './readiness';
import { encryptVault, encryptVaultPq } from './vault-crypto';

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const A = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';

test('fully protected, never-sent EVM address scores 100; Solana is info and not scored', async () => {
  const { vault } = await encryptVaultPq(PHRASE, A, '135790', 2000);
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
  const { vault } = await encryptVaultPq(PHRASE, A, '135790', 2000);
  const clean = assessReadiness({ vault, splitBackupAt: 1, evmNonces: { 1: 0 }, btc: { balance: 5n, reusedAddresses: 0, exposedAddresses: 0, fundsOnExposed: 0n, addressesToMove: [] } });
  assert.equal(clean.score, 100);
  const risky = assessReadiness({ vault, splitBackupAt: 1, evmNonces: { 1: 0 }, btc: { balance: 9n, reusedAddresses: 1, exposedAddresses: 1, fundsOnExposed: 9n, addressesToMove: ['bc1qx'] } });
  assert.equal(risky.score, 90);
  assert.ok(risky.steps.some((s) => /fresh address/.test(s)));
  assert.equal(assessReadiness({ vault, splitBackupAt: 1, evmNonces: { 1: 0 }, btc: null }).items.find((i) => i.id === 'btc')!.status, 'info');
});
