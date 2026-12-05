import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

import type { ScryptParams } from './kdf';
import {
  isVaultV1,
  isVaultV2,
  tryDecryptVault,
  type OpenVault,
  type VaultV1Record,
  type VaultV2Record,
} from './vault-crypto';
import {
  generateDeviceKeys,
  isVaultV4,
  openVaultV4,
  openVaultV4WithDek,
  openVaultV4WithPinKey,
  sameDeviceKeys,
  sealVaultV4,
  type DeviceKeys,
  type VaultV4Record,
} from './vault-v4';

/**
 * Vault lifecycle (unlock, migrate, PIN change, biometric unlock) over a small storage interface, so the
 * exact logic the app runs is unit-tested without a phone. The recovery phrase only ever moves between the
 * vault and the caller's memory; nothing here logs it.
 */

export type AnyVault = VaultV1Record | VaultV2Record | VaultV4Record;
export type LegacyPinRecord = { salt: string; hash: string };

export type GatedDekRead = { status: 'ok'; dek: Uint8Array } | { status: 'missing' } | { status: 'cancelled' };

export interface VaultStore {
  loadVaultRaw(): Promise<unknown>;
  saveVaultRaw(vault: object): Promise<void>;
  loadDeviceKeys(): Promise<DeviceKeys | null>;
  saveDeviceKeys(keys: DeviceKeys): Promise<void>;
  /** Old fast-hash PIN record (builds up to 1.0.11). Only read to open a v1 plaintext vault once. */
  loadLegacyPinRecord(): Promise<LegacyPinRecord | null>;
  clearLegacyPinRecord(): Promise<void>;
  /** Old biometric copy of the vault key, stored without an OS authentication gate. */
  clearLegacyBiometricDek(): Promise<void>;
  /** Vault key behind OS biometrics (requireAuthentication). The OS shows the prompt. */
  loadGatedDek(prompt: string): Promise<GatedDekRead>;
  clearGatedDek(): Promise<void>;
}

export function parseAnyVault(value: unknown): AnyVault | null {
  if (isVaultV4(value)) return value;
  if (isVaultV2(value)) return value;
  if (isVaultV1(value)) return value;
  return null;
}

/** 1 = plaintext, 2 = PIN-only, 3 = v2 + old PQ block, 4 = current. */
export function vaultFormat(v: AnyVault | null): 0 | 1 | 2 | 3 | 4 {
  if (!v) return 0;
  if (v.version === 4) return 4;
  if (v.version === 1) return 1;
  return v.pq ? 3 : 2;
}

/** The pre-1.0.12 PIN check (one SHA-256). Kept ONLY to open a v1 plaintext vault for migration. */
export function legacyPinHash(pin: string, salt: string): string {
  return bytesToHex(sha256(utf8ToBytes(`${salt}:${pin}`)));
}

export type UnlockResult =
  | { status: 'ok'; opened: OpenVault; migratedFrom: 1 | 2 | 3 | null }
  | { status: 'wrong-pin' }
  | { status: 'no-wallet' }
  /** v4 vault but this phone's secure keys are gone (e.g. OS keystore reset). Restore from phrase/backup. */
  | { status: 'device-keys-missing' };

async function ensureDeviceKeys(store: VaultStore, fresh: boolean): Promise<DeviceKeys> {
  const existing = fresh ? null : await store.loadDeviceKeys();
  if (existing) return existing;
  const keys = generateDeviceKeys();
  await store.saveDeviceKeys(keys);
  const back = await store.loadDeviceKeys();
  if (!sameDeviceKeys(keys, back)) throw new Error('Secure storage did not keep the device keys');
  return keys;
}

/**
 * Seal a v4 vault, save it, read it back and open it with all three locks before anything old is deleted.
 * On any failure the previous record is put back and this throws, so the wallet never ends up unopenable.
 */
async function commitV4(
  store: VaultStore,
  input: { mnemonic: string; address: string; pin: string; dek?: Uint8Array; freshDevice: boolean; params?: ScryptParams },
  previousRaw: unknown,
): Promise<{ vault: VaultV4Record; dek: Uint8Array }> {
  const device = await ensureDeviceKeys(store, input.freshDevice);
  const sealed = await sealVaultV4({ ...input, device });
  try {
    await store.saveVaultRaw(sealed.vault);
    const back = await store.loadVaultRaw();
    if (!isVaultV4(back)) throw new Error('Vault did not save');
    const check = openVaultV4WithPinKey(back, sealed.pinKey, await store.loadDeviceKeys());
    if (!check.ok || check.opened.mnemonic !== input.mnemonic) throw new Error('Vault did not re-open');
  } catch (error) {
    if (previousRaw && typeof previousRaw === 'object') {
      await store.saveVaultRaw(previousRaw as object).catch(() => undefined);
    }
    throw error;
  }
  return { vault: sealed.vault, dek: sealed.dek };
}

/** New or imported wallet: fresh device keys, v4 straight away. */
export async function createVault(
  store: VaultStore,
  mnemonic: string,
  address: string,
  pin: string,
  params?: ScryptParams,
): Promise<{ vault: VaultV4Record; dek: Uint8Array }> {
  const made = await commitV4(store, { mnemonic, address, pin, freshDevice: true, params }, null);
  await store.clearLegacyPinRecord();
  await store.clearLegacyBiometricDek();
  await store.clearGatedDek();
  return made;
}

/**
 * Check the PIN by opening the vault (the only PIN check there is), migrating older formats to v4 on the way.
 * A migration failure never blocks a correct PIN: the old record stays and is retried next time.
 */
export async function unlockWithPinCore(
  store: VaultStore,
  pin: string,
  opts: { params?: ScryptParams; onMigrationError?: (e: unknown) => void } = {},
): Promise<UnlockResult> {
  const raw = await store.loadVaultRaw();
  const vault = parseAnyVault(raw);
  if (!vault) return { status: 'no-wallet' };

  if (vault.version === 4) {
    const r = await openVaultV4(vault, pin, await store.loadDeviceKeys());
    if (r.ok) return { status: 'ok', opened: r.opened, migratedFrom: null };
    return r.reason === 'device-keys' ? { status: 'device-keys-missing' } : { status: 'wrong-pin' };
  }

  let opened: OpenVault | null = null;
  let from: 1 | 2 | 3;
  if (vault.version === 1) {
    from = 1;
    const record = await store.loadLegacyPinRecord();
    if (!record || legacyPinHash(pin, record.salt) !== record.hash) return { status: 'wrong-pin' };
    opened = { mnemonic: vault.mnemonic, address: vault.address, dek: new Uint8Array(0) };
  } else {
    from = vault.pq ? 3 : 2;
    opened = await tryDecryptVault(vault, pin);
    if (!opened) return { status: 'wrong-pin' };
  }

  try {
    const keepDek = from === 1 ? undefined : opened.dek;
    const made = await commitV4(
      store,
      { mnemonic: opened.mnemonic, address: opened.address, pin, dek: keepDek, freshDevice: false, params: opts.params },
      raw,
    );
    await store.clearLegacyPinRecord();
    // The old biometric copy had no OS gate. Delete it; the app re-stores a gated copy after this unlock.
    await store.clearLegacyBiometricDek();
    return { status: 'ok', opened: { ...opened, dek: made.dek }, migratedFrom: from };
  } catch (error) {
    opts.onMigrationError?.(error);
    if (from === 1) {
      // Never keep running on a plaintext vault without an encrypted copy; v1 has no key to hand out.
      return { status: 'ok', opened: { ...opened, dek: new Uint8Array(0) }, migratedFrom: null };
    }
    return { status: 'ok', opened, migratedFrom: null };
  }
}

export async function changePinCore(
  store: VaultStore,
  oldPin: string,
  newPin: string,
  params?: ScryptParams,
): Promise<UnlockResult> {
  const first = await unlockWithPinCore(store, oldPin, { params });
  if (first.status !== 'ok') return first;
  const raw = await store.loadVaultRaw();
  const made = await commitV4(
    store,
    {
      mnemonic: first.opened.mnemonic,
      address: first.opened.address,
      pin: newPin,
      dek: first.opened.dek.length ? first.opened.dek : undefined,
      freshDevice: false,
      params,
    },
    raw,
  );
  await store.clearLegacyPinRecord();
  return { status: 'ok', opened: { ...first.opened, dek: made.dek }, migratedFrom: first.migratedFrom };
}

export type BiometricResult =
  | { status: 'ok'; opened: OpenVault }
  | { status: 'cancelled' }
  /** Older vault: the PIN is needed once to finish the security upgrade, then biometrics work again. */
  | { status: 'needs-pin' }
  /** No gated key (never stored, or the OS invalidated it after a biometric change). Use the PIN. */
  | { status: 'unavailable' };

/**
 * Biometric unlock. The OS biometric prompt guards the read of the vault key (requireAuthentication), so app
 * code cannot skip it. Legacy (v1-v3) vaults never open by biometrics: their old ungated key is deleted and
 * the user enters the PIN once, which upgrades the vault to v4.
 */
export async function unlockWithBiometricsCore(store: VaultStore, prompt: string): Promise<BiometricResult> {
  const vault = parseAnyVault(await store.loadVaultRaw());
  if (!vault) return { status: 'unavailable' };
  if (vault.version !== 4) {
    await store.clearLegacyBiometricDek();
    return { status: 'needs-pin' };
  }
  const read = await store.loadGatedDek(prompt);
  if (read.status === 'cancelled') return { status: 'cancelled' };
  if (read.status === 'missing') return { status: 'unavailable' };
  const opened = openVaultV4WithDek(vault, read.dek);
  if (!opened) {
    await store.clearGatedDek();
    return { status: 'unavailable' };
  }
  return { status: 'ok', opened };
}

/** Wallet exists on this install (v1 also needs its old PIN record, or it cannot be unlocked). */
export async function hasWalletCore(store: VaultStore): Promise<boolean> {
  const vault = parseAnyVault(await store.loadVaultRaw());
  if (!vault) return false;
  if (vault.version === 1) return Boolean(await store.loadLegacyPinRecord());
  return true;
}
