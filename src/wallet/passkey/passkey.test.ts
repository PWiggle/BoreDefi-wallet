import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { addBackupPasskey, authenticatePasskey, createPasskeyAccount } from './account';
import { readAaConfig } from './config';
import { createMemoryPasskeyStore } from './memory-store';
import { generateP256Keypair, signP256, verifyP256 } from './p256';
import { unwrapPrivateKeyWithPin, wrapPrivateKeyWithPin } from './pin-wrap';
import { webAuthnAvailable } from './webauthn';

const FAST = { N: 2 ** 14, r: 8, p: 1 };
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('device P-256 fallback creates a passkey account when WebAuthn is unavailable', async () => {
  assert.equal(webAuthnAvailable({ credentials: undefined }), false);
  const store = createMemoryPasskeyStore();
  const account = await createPasskeyAccount({ store, preferWebAuthn: true, now: 1_700_000_000_000 });
  assert.equal(account.version, 1);
  assert.equal(account.owners.length, 1);
  assert.equal(account.owners[0]?.kind, 'device-p256');
  assert.match(account.address, /^0x[0-9a-fA-F]{40}$/);
  assert.equal(account.rpId, 'boredefi.com');
  assert.equal(store.keys.size, 1);
});

test('passkey authenticate signs a challenge and rejects a missing key', async () => {
  const store = createMemoryPasskeyStore();
  await createPasskeyAccount({ store, preferWebAuthn: false });
  const challenge = new Uint8Array(32).fill(7);
  const assertion = await authenticatePasskey({ store, challenge, prompt: 'test' });
  assert.equal(assertion.kind, 'device-p256');
  assert.match(assertion.signature, /^0x[0-9a-f]{128}$/);
  const empty = createMemoryPasskeyStore();
  await assert.rejects(() => authenticatePasskey({ store: empty, challenge }));
});

test('backup passkey adds a second owner without changing the smart-account address', async () => {
  const store = createMemoryPasskeyStore();
  const first = await createPasskeyAccount({ store, preferWebAuthn: false });
  const next = await addBackupPasskey({ store, preferWebAuthn: false });
  assert.equal(next.address, first.address);
  assert.equal(next.owners.length, 2);
  const second = await authenticatePasskey({ store, challenge: new Uint8Array(32).fill(3), ownerIndex: 1 });
  assert.equal(second.ownerIndex, 1);
});

test('PIN wrap round-trips a device private key and rejects a wrong PIN', async () => {
  const keys = generateP256Keypair();
  const wrapped = await wrapPrivateKeyWithPin(keys.privateKeyHex, '135790', FAST);
  assert.equal(await unwrapPrivateKeyWithPin(wrapped, '135790'), keys.privateKeyHex);
  assert.equal(await unwrapPrivateKeyWithPin(wrapped, '000000'), null);
  assert.doesNotMatch(wrapped, new RegExp(keys.privateKeyHex));
});

test('P-256 sign/verify uses a 32-byte digest', () => {
  const keys = generateP256Keypair();
  const digest = new Uint8Array(32).fill(9);
  const sig = signP256(digest, keys.privateKeyHex);
  assert.equal(verifyP256(digest, sig, keys.publicKey), true);
  digest[0] = 1;
  assert.equal(verifyP256(digest, sig, keys.publicKey), false);
});

test('AA config ignores REPLACE_ME and never requires a paid key', () => {
  const empty = readAaConfig({ bundlerUrl: '', paymasterUrl: 'REPLACE_ME' });
  assert.equal(empty.bundlerConfigured, false);
  assert.equal(empty.paymasterConfigured, false);
  const live = readAaConfig({ bundlerUrl: 'https://bundler.example', paymasterUrl: 'https://paymaster.example' });
  assert.equal(live.bundlerConfigured, true);
  assert.equal(live.paymasterUrl, 'https://paymaster.example');
});

test('onboarding offers Passkey Quick Start and keeps classic create/import', () => {
  const welcome = read('../../screens/WelcomeScreen.tsx');
  assert.match(welcome, /Quick Start with Passkey \(No Seed Phrase\)/);
  assert.match(welcome, /Classic Self-Custody \/ Import Wallet/);
  assert.match(welcome, /Create new wallet/);
  assert.match(welcome, /Import recovery phrase/);
  assert.doesNotMatch(welcome, /unhackable|quantum-proof/);
});

test('Settings exposes Passkey & Smart Wallet management', () => {
  const settings = read('../../screens/SettingsScreen.tsx');
  const screen = read('../../screens/PasskeySmartWalletScreen.tsx');
  assert.match(settings, /Passkey & Smart Wallet/);
  assert.match(screen, /Add backup passkey/);
  assert.match(screen, /classic self-custody/);
  assert.match(screen, /Counterfactual address/);
});

test('native passkey private keys are stored with OS biometric requireAuthentication', () => {
  const store = read('./native-store.ts');
  assert.match(store, /requireAuthentication: true/);
  assert.match(store, /WHEN_UNLOCKED_THIS_DEVICE_ONLY/);
});
