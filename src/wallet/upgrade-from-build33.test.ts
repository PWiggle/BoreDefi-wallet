import assert from 'node:assert/strict';
import test from 'node:test';

import { checkPin, isPinRecordV2, PIN_RECORD_V2 } from './pin-verify';
import {
  addPqLayer,
  encryptVault,
  isVaultV3,
  loadPqSecrets,
  tryDecryptVault,
  tryOpenVaultWithDek,
  tryUpgradeToPq,
} from './vault-crypto';

const MNEMONIC = 'test test test test test test test test test test test junk';
const ADDRESS = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const FAST = 1000;

// Upgrade from iOS build 33 (PIN marker v2 "vault-kdf", plain v2 vault, biometric key = vault data key).
test('build 33 install: PIN marker v2 + v2 vault unlocks, then upgrades to the PQ layer keeping the same data key', async () => {
  const sealed = await encryptVault(MNEMONIC, ADDRESS, '123456', FAST);
  assert.ok(isPinRecordV2(PIN_RECORD_V2));

  const check = await checkPin('123456', sealed.vault, PIN_RECORD_V2);
  assert.ok(check.ok && check.kind === 'v2');
  if (!check.ok || check.kind !== 'v2') return;
  assert.equal(check.upgradeRecord, false);
  assert.equal(check.opened.mnemonic, MNEMONIC);

  assert.deepEqual((await checkPin('654321', sealed.vault, PIN_RECORD_V2)).ok, false);

  const upgraded = tryUpgradeToPq(sealed.vault, check.opened);
  assert.ok(upgraded && isVaultV3(upgraded));
  if (!upgraded) return;

  // Same PIN still opens it, with the marker record from build 33.
  const again = await checkPin('123456', upgraded, PIN_RECORD_V2);
  assert.ok(again.ok && again.kind === 'v2');
  // The Face ID key from build 33 is the vault data key; it still opens the upgraded vault.
  const viaBio = tryOpenVaultWithDek(upgraded, sealed.dek);
  assert.equal(viaBio?.mnemonic, MNEMONIC);
  assert.ok(loadPqSecrets(upgraded, sealed.dek));
});

test('changing the PIN after the upgrade keeps the PQ keys and the data key', async () => {
  const sealed = await encryptVault(MNEMONIC, ADDRESS, '123456', FAST);
  const v3 = addPqLayer(sealed.vault, MNEMONIC, sealed.dek);
  const existing = loadPqSecrets(v3, sealed.dek);
  assert.ok(existing);
  const rewrapped = await encryptVault(MNEMONIC, ADDRESS, '246810', FAST, sealed.dek);
  const v3b = addPqLayer(rewrapped.vault, MNEMONIC, sealed.dek, existing ?? undefined);
  assert.equal(await tryDecryptVault(v3b, '123456'), null);
  assert.equal((await tryDecryptVault(v3b, '246810'))?.mnemonic, MNEMONIC);
  assert.equal(loadPqSecrets(v3b, sealed.dek)?.kemPublicKey, existing?.kemPublicKey);
  assert.equal(tryOpenVaultWithDek(v3b, sealed.dek)?.mnemonic, MNEMONIC);
});
