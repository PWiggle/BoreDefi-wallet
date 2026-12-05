import assert from 'node:assert/strict';
import { scryptSync } from 'node:crypto';
import test from 'node:test';

import { scryptKey, SCRYPT_DEFAULT } from './kdf';
import { encryptVault, encryptVaultPq } from './vault-crypto';
import { memoryVaultStore } from './vault-memory-store';
import {
  changePinCore,
  createVault,
  hasWalletCore,
  legacyPinHash,
  parseAnyVault,
  unlockWithBiometricsCore,
  unlockWithPinCore,
  vaultFormat,
} from './vault-session';
import {
  decodeDeviceKeys,
  deviceKeysMatch,
  encodeDeviceKeys,
  generateDeviceKeys,
  isVaultV4,
  openVaultV4,
  openVaultV4WithDek,
  sealVaultV4,
} from './vault-v4';

// Throwaway BIP39 test vector, never a real wallet. Never printed.
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ADDRESS = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const PIN = '135790';
const FAST = { N: 2 ** 14, r: 8, p: 1 };

test('scrypt: noble fallback matches OpenSSL (what react-native-quick-crypto runs on the phone)', async () => {
  const salt = Uint8Array.from([0, 1, 2, 0, 255, 16, 32, 64, 128, 7, 9, 11, 13, 15, 17, 19]);
  const ours = await scryptKey(PIN, salt, SCRYPT_DEFAULT);
  const openssl = scryptSync(Buffer.from(PIN), Buffer.from(salt), 32, { N: SCRYPT_DEFAULT.N, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  assert.equal(Buffer.from(ours).toString('hex'), openssl.toString('hex'));
  assert.equal(SCRYPT_DEFAULT.N, 2 ** 15);
});

test('v4 seals with PIN + device key + ML-KEM-768+X25519, and nothing secret is in the record', async () => {
  const device = generateDeviceKeys();
  const { vault, dek } = await sealVaultV4({ mnemonic: PHRASE, address: ADDRESS, pin: PIN, device, params: FAST });
  assert.equal(vault.version, 4);
  assert.ok(isVaultV4(vault));
  const text = JSON.stringify(vault);
  assert.doesNotMatch(text, /abandon/);
  assert.ok(!text.includes(Buffer.from(device.deviceKey).toString('hex')));
  assert.ok(!text.includes(Buffer.from(device.kemSecretKey).toString('hex')));
  assert.ok(!text.includes(Buffer.from(dek).toString('hex')));
  assert.equal(vault.kemCiphertext.length, 1120 * 2, 'X-Wing ciphertext');
  const r = await openVaultV4(vault, PIN, device);
  assert.ok(r.ok && r.opened.mnemonic === PHRASE);
});

test('v4: wrong PIN fails; right PIN without THIS phone\'s device keys fails (no offline guessing)', async () => {
  const device = generateDeviceKeys();
  const { vault } = await sealVaultV4({ mnemonic: PHRASE, address: ADDRESS, pin: PIN, device, params: FAST });
  assert.deepEqual(await openVaultV4(vault, '000000', device), { ok: false, reason: 'wrong-pin' });
  assert.deepEqual(await openVaultV4(vault, PIN, null), { ok: false, reason: 'device-keys' });
  assert.deepEqual(await openVaultV4(vault, PIN, generateDeviceKeys()), { ok: false, reason: 'device-keys' });
  // Same device key but a different post-quantum secret: still refused. The KEM is a real, independent lock.
  const otherKem = { deviceKey: device.deviceKey, kemSecretKey: generateDeviceKeys().kemSecretKey };
  assert.equal(deviceKeysMatch(vault, otherKem), false);
  assert.deepEqual(await openVaultV4(vault, PIN, otherKem), { ok: false, reason: 'device-keys' });
});

test('v4: the right PIN and right device key with a wrong post-quantum secret still cannot decrypt', async () => {
  const device = generateDeviceKeys();
  const { vault } = await sealVaultV4({ mnemonic: PHRASE, address: ADDRESS, pin: PIN, device, params: FAST });
  const { openVaultV4WithPinKey, deriveV4PinKey } = await import('./vault-v4');
  const pinKey = await deriveV4PinKey(PIN, vault.salt, vault);
  assert.ok(openVaultV4WithPinKey(vault, pinKey, device).ok);
  const attacker = { deviceKey: device.deviceKey, kemSecretKey: generateDeviceKeys().kemSecretKey };
  assert.equal(openVaultV4WithPinKey(vault, pinKey, attacker).ok, false);
});

test('v4: every field is authenticated (tamper -> no open)', async () => {
  const device = generateDeviceKeys();
  const { vault, dek } = await sealVaultV4({ mnemonic: PHRASE, address: ADDRESS, pin: PIN, device, params: FAST });
  assert.equal(openVaultV4WithDek({ ...vault, address: '0x0000000000000000000000000000000000000001' }, dek), null);
  assert.equal(openVaultV4WithDek({ ...vault, kemCiphertext: vault.kemCiphertext.replace(/^./, (c) => (c === 'a' ? 'b' : 'a')) }, dek), null);
  assert.equal((await openVaultV4({ ...vault, N: 2 ** 15 }, PIN, device)).ok, false);
  assert.equal(isVaultV4({ ...vault, N: 1024 }), false, 'downgraded KDF cost is rejected');
});

test('device keys round-trip through their storage encoding', () => {
  const k = generateDeviceKeys();
  const back = decodeDeviceKeys(encodeDeviceKeys(k));
  assert.ok(back);
  assert.deepEqual(back!.deviceKey, k.deviceKey);
  assert.deepEqual(back!.kemSecretKey, k.kemSecretKey);
  assert.equal(decodeDeviceKeys('{"v":1,"d":"00","k":"00"}'), null);
  assert.equal(decodeDeviceKeys(null), null);
});

// ---- Lifecycle on the same code the app runs (VaultStore) ----------------------------------------------------

test('new wallet: v4 straight away, PIN unlock works, no PIN hash stored anywhere', async () => {
  const s = memoryVaultStore();
  const made = await createVault(s, PHRASE, ADDRESS, PIN, FAST);
  assert.equal(made.vault.version, 4);
  assert.equal(s.pinRecord, null);
  assert.ok(s.deviceKeys);
  assert.equal(await hasWalletCore(s), true);
  const ok = await unlockWithPinCore(s, PIN);
  assert.equal(ok.status, 'ok');
  assert.equal(ok.status === 'ok' && ok.opened.mnemonic, PHRASE);
  assert.equal(ok.status === 'ok' && ok.migratedFrom, null);
  assert.equal((await unlockWithPinCore(s, '999999')).status, 'wrong-pin');
});

test('migration v1 (plaintext + old SHA-256 PIN record) -> v4 on PIN unlock; old record deleted', async () => {
  const s = memoryVaultStore();
  s.vault = { version: 1, address: ADDRESS, mnemonic: PHRASE };
  s.pinRecord = { salt: 'uuid-salt', hash: legacyPinHash(PIN, 'uuid-salt') };
  assert.equal(await hasWalletCore(s), true);
  assert.equal((await unlockWithPinCore(s, '111111', { params: FAST })).status, 'wrong-pin');
  assert.equal(vaultFormat(parseAnyVault(s.vault)), 1, 'wrong PIN changes nothing');
  const r = await unlockWithPinCore(s, PIN, { params: FAST });
  assert.equal(r.status, 'ok');
  assert.equal(r.status === 'ok' && r.migratedFrom, 1);
  assert.equal(vaultFormat(parseAnyVault(s.vault)), 4);
  assert.doesNotMatch(JSON.stringify(s.vault), /abandon/);
  assert.equal(s.pinRecord, null);
  const again = await unlockWithPinCore(s, PIN);
  assert.ok(again.status === 'ok' && again.opened.mnemonic === PHRASE && again.migratedFrom === null);
});

test('legacy PIN hash matches expo-crypto SHA-256 of "salt:pin" (hex)', async () => {
  const { createHash } = await import('node:crypto');
  assert.equal(legacyPinHash('123456', 'abc'), createHash('sha256').update('abc:123456').digest('hex'));
});

for (const from of [2, 3] as const) {
  test(`migration v${from} -> v4 on PIN unlock keeps the vault key; old ungated biometric key deleted`, async () => {
    const s = memoryVaultStore();
    const sealed = from === 2 ? await encryptVault(PHRASE, ADDRESS, PIN, 2000) : await encryptVaultPq(PHRASE, ADDRESS, PIN, 2000);
    s.vault = sealed.vault;
    s.pinRecord = { salt: 'x', hash: legacyPinHash(PIN, 'x') };
    s.legacyBioDek = sealed.dek;
    assert.equal(vaultFormat(parseAnyVault(s.vault)), from);
    assert.equal((await unlockWithPinCore(s, '000000', { params: FAST })).status, 'wrong-pin');
    const r = await unlockWithPinCore(s, PIN, { params: FAST });
    assert.equal(r.status, 'ok');
    assert.ok(r.status === 'ok' && r.migratedFrom === from && r.opened.mnemonic === PHRASE);
    assert.deepEqual(r.status === 'ok' && r.opened.dek, sealed.dek, 'same vault key');
    assert.equal(vaultFormat(parseAnyVault(s.vault)), 4);
    assert.equal(s.pinRecord, null);
    assert.equal(s.legacyBioDek, null);
    assert.equal((await unlockWithPinCore(s, PIN)).status, 'ok');
  });
}

test('migration never strands the wallet: a failed v4 write puts the old vault back and the PIN still works', async () => {
  const s = memoryVaultStore();
  const sealed = await encryptVaultPq(PHRASE, ADDRESS, PIN, 2000);
  s.vault = sealed.vault;
  s.failWrites = 1;
  let reported = false;
  const r = await unlockWithPinCore(s, PIN, { params: FAST, onMigrationError: () => (reported = true) });
  assert.ok(r.status === 'ok' && r.opened.mnemonic === PHRASE && r.migratedFrom === null);
  assert.equal(reported, true);
  assert.equal(vaultFormat(parseAnyVault(s.vault)), 3, 'old record restored');
  const retry = await unlockWithPinCore(s, PIN, { params: FAST });
  assert.ok(retry.status === 'ok' && retry.migratedFrom === 3);
});

test('v4 vault whose device keys are gone reports device-keys-missing (not a wrong PIN)', async () => {
  const s = memoryVaultStore();
  await createVault(s, PHRASE, ADDRESS, PIN, FAST);
  s.deviceKeys = null;
  assert.equal((await unlockWithPinCore(s, PIN)).status, 'device-keys-missing');
});

test('PIN change: old PIN stops working, new PIN works, vault key unchanged', async () => {
  const s = memoryVaultStore();
  const made = await createVault(s, PHRASE, ADDRESS, PIN, FAST);
  assert.equal((await changePinCore(s, '000000', '246810', FAST)).status, 'wrong-pin');
  const r = await changePinCore(s, PIN, '246810', FAST);
  assert.ok(r.status === 'ok');
  assert.deepEqual(r.status === 'ok' && r.opened.dek, made.dek);
  assert.equal((await unlockWithPinCore(s, PIN)).status, 'wrong-pin');
  assert.equal((await unlockWithPinCore(s, '246810')).status, 'ok');
});

test('PIN change on a v2 vault migrates it and applies the new PIN', async () => {
  const s = memoryVaultStore();
  s.vault = (await encryptVault(PHRASE, ADDRESS, PIN, 2000)).vault;
  const r = await changePinCore(s, PIN, '864200', FAST);
  assert.ok(r.status === 'ok');
  assert.equal(vaultFormat(parseAnyVault(s.vault)), 4);
  assert.equal((await unlockWithPinCore(s, '864200')).status, 'ok');
  assert.equal((await unlockWithPinCore(s, PIN)).status, 'wrong-pin');
});

test('biometric unlock: v4 opens only through the OS-gated key; cancel and missing are handled', async () => {
  const s = memoryVaultStore();
  const made = await createVault(s, PHRASE, ADDRESS, PIN, FAST);
  assert.deepEqual(await unlockWithBiometricsCore(s, 'p'), { status: 'unavailable' }, 'nothing gated yet');
  s.gatedDek = made.dek;
  const ok = await unlockWithBiometricsCore(s, 'p');
  assert.ok(ok.status === 'ok' && ok.opened.mnemonic === PHRASE);
  s.gatedRead = 'cancelled';
  assert.deepEqual(await unlockWithBiometricsCore(s, 'p'), { status: 'cancelled' });
  s.gatedRead = 'ok';
  s.gatedDek = new Uint8Array(32).fill(7);
  assert.deepEqual(await unlockWithBiometricsCore(s, 'p'), { status: 'unavailable' });
  assert.equal(s.gatedDek, null, 'a gated key that does not open the vault is deleted');
});

test('biometric unlock on an older vault asks for the PIN once (upgrade) and deletes the ungated key', async () => {
  for (const make of [
    async () => ({ version: 1 as const, address: ADDRESS, mnemonic: PHRASE }),
    async () => (await encryptVault(PHRASE, ADDRESS, PIN, 2000)).vault,
    async () => (await encryptVaultPq(PHRASE, ADDRESS, PIN, 2000)).vault,
  ]) {
    const s = memoryVaultStore();
    s.vault = await make();
    s.pinRecord = { salt: 'x', hash: legacyPinHash(PIN, 'x') };
    s.legacyBioDek = new Uint8Array(32).fill(1);
    assert.deepEqual(await unlockWithBiometricsCore(s, 'p'), { status: 'needs-pin' });
    assert.equal(s.legacyBioDek, null);
    // ...and after that one PIN unlock the vault is v4.
    assert.equal((await unlockWithPinCore(s, PIN, { params: FAST })).status, 'ok');
    assert.equal(vaultFormat(parseAnyVault(s.vault)), 4);
  }
});
