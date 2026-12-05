import assert from 'node:assert/strict';
import test from 'node:test';

import {
  addPqLayer, decryptVault, encryptVault, encryptVaultPq, isVaultV3, loadPqSecrets, migrateVaultV1, rewrapVault,
  tryDecryptVault, tryOpenVaultWithDek, tryUpgradeToPq,
} from './vault-crypto';
import {
  signBackup, verifyBackup, verifyPqSignature,
} from './pq-vault';

// Throwaway test phrase (the well-known BIP39 test vector), never a real wallet.
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ADDRESS = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const PIN = '135790';
const ITER = 2000;

test('v2 -> v3 migration keeps phrase, key and PIN unlock; record stays version 2 for old builds', async () => {
  const v2 = (await encryptVault(PHRASE, ADDRESS, PIN, ITER)).vault;
  assert.equal(isVaultV3(v2), false);
  const opened = await decryptVault(v2, PIN);
  const v3 = tryUpgradeToPq(v2, opened);
  assert.ok(v3);
  assert.equal(v3.version, 2);
  assert.equal(isVaultV3(v3), true);
  const again = await decryptVault(v3, PIN);
  assert.equal(again.mnemonic, PHRASE);
  assert.deepEqual(again.dek, opened.dek);
  assert.equal(tryOpenVaultWithDek(v3, opened.dek)?.mnemonic, PHRASE);
  assert.equal(tryUpgradeToPq(v3, again), null, 'already v3');
  assert.ok(!JSON.stringify(v3).includes('abandon'), 'no plaintext phrase in stored record');
});

test('v1 plaintext migrates straight to v3', async () => {
  const sealed = await migrateVaultV1({ version: 1, address: ADDRESS, mnemonic: PHRASE }, PIN, ITER);
  assert.equal(isVaultV3(sealed.vault), true);
  assert.equal((await decryptVault(sealed.vault, PIN)).mnemonic, PHRASE);
});

test('wrong PIN fails on v3', async () => {
  const { vault } = await encryptVaultPq(PHRASE, ADDRESS, PIN, ITER);
  assert.equal(await tryDecryptVault(vault, '000000'), null);
});

test('tamper detection: pq block, public fields and ciphertext', async () => {
  const { vault, dek } = await encryptVaultPq(PHRASE, ADDRESS, PIN, ITER);
  const flip = (h: string) => (h[0] === 'a' ? 'b' : 'a') + h.slice(1);
  assert.equal(verifyPqSignature(vault), true);
  // address is not covered by AES-GCM; the ML-DSA signature must catch it
  assert.equal(tryOpenVaultWithDek({ ...vault, address: '0x0000000000000000000000000000000000000001' }, dek), null);
  assert.equal(tryOpenVaultWithDek({ ...vault, iterations: vault.iterations + 1 }, dek), null);
  assert.equal(tryOpenVaultWithDek({ ...vault, ciphertext: flip(vault.ciphertext) }, dek), null);
  assert.equal(tryOpenVaultWithDek({ ...vault, pq: { ...vault.pq!, signature: flip(vault.pq!.signature) } }, dek), null);
  assert.equal(tryOpenVaultWithDek({ ...vault, pq: { ...vault.pq!, kemCiphertext: flip(vault.pq!.kemCiphertext) } }, dek), null);
  // attacker swaps in a whole new PQ block signed with their own keys: fingerprint sealed in AES payload mismatches
  const other = addPqLayer((await encryptVault(PHRASE, ADDRESS, PIN, ITER)).vault, PHRASE, dek);
  assert.equal(tryOpenVaultWithDek({ ...vault, pq: other.pq }, dek), null);
  // stripping the PQ block is a downgrade to plain v2: still opens (compat) but isVaultV3 says false
  assert.equal(isVaultV3({ ...vault, pq: undefined }), false);
});

// Device-authorization, KEM unwrap and seal-to-recipient helpers were never wired into the app and were removed
// (audit 2026-12-04). The real hybrid-KEM use is now vault v4 (vault-v4.test.ts).
test('ML-DSA-65: legacy v1 signed backups verify and reject tampering', async () => {
  const { vault, dek } = await encryptVaultPq(PHRASE, ADDRESS, PIN, ITER);
  const keys = loadPqSecrets(vault, dek)!;
  const file = signBackup('deadbeef', keys.dsaSecretKey, keys.dsaPublicKey, 1700000000000);
  assert.equal(verifyBackup(file, keys.dsaPublicKey), true);
  assert.equal(verifyBackup({ ...file, payload: 'deadbeee' }), false);
  assert.equal(verifyBackup({ ...file, createdAt: 1 }), false);
  assert.equal(verifyBackup(file, 'aa'), false);
});

test('PIN change keeps the same PQ identity and a valid signature', async () => {
  const { vault, dek } = await encryptVaultPq(PHRASE, ADDRESS, PIN, ITER);
  const re = await rewrapVault(vault, PIN, '246810');
  assert.ok(re);
  assert.equal(re.vault.pq!.dsaPublicKey, vault.pq!.dsaPublicKey);
  assert.equal((await decryptVault(re.vault, '246810')).mnemonic, PHRASE);
  assert.deepEqual(re.dek, dek);
  assert.equal(await tryDecryptVault(re.vault, PIN), null);
});
