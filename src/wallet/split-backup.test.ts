import assert from 'node:assert/strict';
import test from 'node:test';

import { createSplitBackup, decryptShare, parseBackupFile, parseShareFile, restoreFromShares } from './split-backup';
import { encryptVaultPq } from './vault-crypto';

// Throwaway BIP39 test vector phrase, not a real wallet.
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ADDRESS = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const holders = [
  { label: 'Phone', passphrase: 'correct horse battery' },
  { label: 'Spouse', passphrase: 'purple elephant dance' },
  { label: 'Safe', passphrase: 'granite lantern whisper' },
];
const ITER = 2000;

async function setup() {
  const { vault, dek } = await encryptVaultPq(PHRASE, ADDRESS, '135790', ITER);
  const split = await createSplitBackup(vault, dek, holders, 2, ITER);
  return { vault, dek, ...split };
}
const pick = (s: Awaited<ReturnType<typeof setup>>, idx: number[]) => idx.map((i) => ({ file: s.shares[i], passphrase: holders[i].passphrase }));

test('any 2 of 3 shares restore the wallet', async () => {
  const s = await setup();
  for (const pair of [[0, 1], [0, 2], [1, 2]]) {
    const r = await restoreFromShares(s.backup, pick(s, pair));
    assert.ok(r.ok);
    if (r.ok) { assert.equal(r.mnemonic, PHRASE); assert.equal(r.address, ADDRESS); }
  }
});

test('1 share is not enough; wrong passphrase fails; duplicate share rejected', async () => {
  const s = await setup();
  const one = await restoreFromShares(s.backup, pick(s, [0]));
  assert.equal(one.ok, false);
  const wrong = await restoreFromShares(s.backup, [{ file: s.shares[0], passphrase: 'not the passphrase' }, ...pick(s, [1])]);
  assert.equal(wrong.ok, false);
  const dup = await restoreFromShares(s.backup, [...pick(s, [0]), ...pick(s, [0])]);
  assert.equal(dup.ok, false);
  assert.equal(await decryptShare(s.shares[0], 'nope nope nope'), null);
});

test('share files hold no phrase and no plaintext key; files survive JSON round trip', async () => {
  const s = await setup();
  const blob = JSON.stringify(s);
  assert.ok(!blob.includes('abandon'));
  const dekHex = Buffer.from(s.dek).toString('hex');
  assert.ok(!blob.includes(dekHex));
  const sh = parseShareFile(JSON.stringify(s.shares[1]));
  const bk = parseBackupFile(JSON.stringify(s.backup));
  assert.ok(sh && bk);
  assert.equal((await restoreFromShares(bk, [{ file: sh, passphrase: holders[1].passphrase }, ...pick(s, [2])])).ok, true);
  assert.equal(parseShareFile('{"x":1}'), null);
  // QR payload (one share) stays small enough for a QR code
  assert.ok(JSON.stringify(s.shares[0]).length < 700);
});

test('tampered backup or mixed sets are rejected', async () => {
  const s = await setup();
  const t = { ...s.backup, payload: s.backup.payload.slice(0, -2) + (s.backup.payload.endsWith('00') ? '11' : '00') };
  assert.equal((await restoreFromShares(t, pick(s, [0, 1]))).ok, false);
  const other = await setup();
  const mixed = await restoreFromShares(s.backup, [...pick(s, [0]), { file: other.shares[1], passphrase: holders[1].passphrase }]);
  assert.equal(mixed.ok, false);
});

test('rejects weak or duplicate passphrases and bad thresholds', async () => {
  const { vault, dek } = await encryptVaultPq(PHRASE, ADDRESS, '135790', ITER);
  await assert.rejects(createSplitBackup(vault, dek, [{ label: 'a', passphrase: 'short' }, holders[1], holders[2]], 2, ITER));
  await assert.rejects(createSplitBackup(vault, dek, [holders[0], holders[0], holders[2]], 2, ITER));
  await assert.rejects(createSplitBackup(vault, dek, holders, 4, ITER));
});
