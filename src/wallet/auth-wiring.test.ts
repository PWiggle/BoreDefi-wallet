import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const storage = read('./storage.ts');
const ctx = read('../context/WalletContext.tsx');
const unlock = read('../screens/UnlockScreen.tsx');
const readiness = read('../screens/ReadinessScreen.tsx');
const backupScreen = read('../screens/SplitBackupScreen.tsx');
const importScreen = read('../screens/ImportWalletScreen.tsx');

test('biometric vault key is stored behind OS biometrics (requireAuthentication) in its own keychain service', () => {
  const bio = storage.slice(storage.indexOf('function bioOptions'), storage.indexOf('function bioOptions') + 400);
  assert.match(bio, /requireAuthentication: true/);
  assert.match(bio, /keychainService: BIO_KEYCHAIN_SERVICE/);
  assert.match(bio, /WHEN_UNLOCKED_THIS_DEVICE_ONLY/);
});

test('device keys (device key + ML-KEM-768/X25519 secret) live in this-device-only SecureStore', () => {
  assert.match(storage, /DEVICE_KEYS_SERVICE/);
  const opt = storage.slice(storage.indexOf('deviceKeyOptions'), storage.indexOf('deviceKeyOptions') + 200);
  assert.match(opt, /WHEN_UNLOCKED_THIS_DEVICE_ONLY/);
});

test('the fast SHA-256 PIN hash is gone: no PIN record is written and the context never checks one', () => {
  assert.doesNotMatch(storage, /export async function savePinRecord/);
  assert.doesNotMatch(ctx, /verifyPin|hashPin|setPin\(/);
  assert.doesNotMatch(read('./pin.ts'), /sha256|digestStringAsync/i);
});

test('PIN unlock, setup, PIN change and biometric unlock all go through the v4 vault core', () => {
  assert.match(ctx, /unlockWithPinCore\(store, pin/);
  assert.match(ctx, /createVault\(store, pending\.mnemonic, pending\.address, pin\)/);
  assert.match(ctx, /changePinCore\(/);
  assert.match(ctx, /unlockWithBiometricsCore\(store, prompt\)/);
});

test('PR #14 guard stays: biometric prompts suppress the auto-lock, auto-prompt fires once per cold start', () => {
  assert.match(ctx, /createPromptGuard\(\)/);
  assert.match(ctx, /isSuppressed\(\)/);
  assert.match(ctx, /withBiometricPrompt/);
  assert.match(unlock, /const autoBiometricPrompt = createOnce\(\)/);
  assert.match(unlock, /autoBiometricPrompt\.take\(\)/);
  assert.match(unlock, /AppState\.currentState !== 'active'/);
  assert.match(unlock, /needs-pin/);
});

test('backups are made in the new format and old ones still import', () => {
  assert.match(ctx, /createSplitBackupV2\(/);
  assert.match(ctx, /saveSplitBackupAt\(Date\.now\(\), 2\)/);
  assert.match(importScreen, /parseAnyBackupFile/);
  assert.match(importScreen, /restoreAnyBackup/);
  assert.match(backupScreen, /generatePassphrase/);
});

test('wording: quantum-ready, never "the first", "quantum-proof" or "unhackable"', () => {
  const r = read('./readiness.ts');
  assert.match(r, /quantum-ready multi-chain wallet/);
  for (const src of [r, readiness, backupScreen, unlock, ctx]) {
    assert.doesNotMatch(src, /one of the first|the first quantum|quantum-proof|unhackable|one leaked file cannot empty/i);
  }
});
