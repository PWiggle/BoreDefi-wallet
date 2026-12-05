import { gcm } from '@noble/ciphers/aes';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';

import { isValidScryptParams, SCRYPT_DEFAULT, scryptKey, type ScryptParams } from './kdf';
import type { OpenVault } from './vault-crypto';

/**
 * Vault v4: three independent locks on the vault key (DEK).
 *
 *   KEK = HKDF-SHA256( scrypt(PIN)  ||  deviceKey  ||  ML-KEM-768+X25519 shared secret )
 *
 *   1. PIN through scrypt (memory-hard, N=2^15 r=8 p=1). No fast PIN hash exists anywhere.
 *   2. deviceKey: 32 random bytes that never leave this phone's secure storage (Android Keystore /
 *      iOS Keychain, this-device-only). Without it the vault record cannot be brute-forced offline at all.
 *   3. Hybrid post-quantum KEM (X-Wing: ML-KEM-768 + X25519). Its secret key is ALSO held only in the
 *      phone's secure storage, separate from the vault record and never sealed under the key it protects.
 *      The vault stores just the KEM ciphertext, so recorded vault data cannot be opened later by breaking
 *      X25519 with a quantum computer.
 *
 * The DEK encrypts the recovery phrase with AES-256-GCM; every field of the record is bound as AAD.
 * Nothing here logs or returns the phrase except to the caller that opened the vault.
 */

export const VAULT_V4_SUITE = 'scrypt+device+mlkem768x25519/aes256gcm' as const;
const DOMAIN = 'boredefi/vault/v4';
const KEK_INFO = utf8ToBytes('boredefi/vault/v4/kek');
const NONCE_LEN = 12;
const KEY_LEN = 32;

export type VaultV4Record = {
  version: 4;
  address: string;
  suite: typeof VAULT_V4_SUITE;
  kdf: 'scrypt';
  N: number;
  r: number;
  p: number;
  salt: string;
  /** SHA-256 of the device key / KEM public key: tells "wrong PIN" apart from "this phone's keys are gone". */
  deviceKeyId: string;
  kemKeyId: string;
  kemCiphertext: string;
  wrapNonce: string;
  wrappedDek: string;
  vaultNonce: string;
  ciphertext: string;
};

/** Secrets that live only in the phone's secure storage (never in the vault record, never in a backup). */
export type DeviceKeys = { deviceKey: Uint8Array; kemSecretKey: Uint8Array };

export function generateDeviceKeys(): DeviceKeys {
  return { deviceKey: randomBytes(KEY_LEN), kemSecretKey: ml_kem768_x25519.keygen().secretKey };
}

export function encodeDeviceKeys(k: DeviceKeys): string {
  return JSON.stringify({ v: 1, d: bytesToHex(k.deviceKey), k: bytesToHex(k.kemSecretKey) });
}

export function decodeDeviceKeys(raw: string | null): DeviceKeys | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as { v?: number; d?: string; k?: string };
    if (j.v !== 1 || !j.d || !j.k) return null;
    const deviceKey = hexToBytes(j.d);
    const kemSecretKey = hexToBytes(j.k);
    return deviceKey.length === KEY_LEN && kemSecretKey.length === KEY_LEN ? { deviceKey, kemSecretKey } : null;
  } catch {
    return null;
  }
}

export function sameDeviceKeys(a: DeviceKeys | null, b: DeviceKeys | null): boolean {
  return !!a && !!b && bytesToHex(a.deviceKey) === bytesToHex(b.deviceKey) && bytesToHex(a.kemSecretKey) === bytesToHex(b.kemSecretKey);
}

function kemPublicKey(k: DeviceKeys): Uint8Array {
  return ml_kem768_x25519.keygen(k.kemSecretKey).publicKey;
}

function deviceKeyId(k: DeviceKeys): string {
  return bytesToHex(sha256(new Uint8Array([...utf8ToBytes(`${DOMAIN}/device-id`), ...k.deviceKey])));
}

function kemKeyId(k: DeviceKeys): string {
  return bytesToHex(sha256(kemPublicKey(k)));
}

/** True when these device keys belong to this vault (checked before any PIN work). */
export function deviceKeysMatch(vault: VaultV4Record, k: DeviceKeys | null): boolean {
  return !!k && vault.deviceKeyId === deviceKeyId(k) && vault.kemKeyId === kemKeyId(k);
}

function header(v: Omit<VaultV4Record, 'wrapNonce' | 'wrappedDek' | 'vaultNonce' | 'ciphertext'>): Uint8Array {
  return utf8ToBytes(
    JSON.stringify([DOMAIN, v.version, v.address, v.suite, v.kdf, v.N, v.r, v.p, v.salt, v.deviceKeyId, v.kemKeyId, v.kemCiphertext]),
  );
}

export function isVaultV4(value: unknown): value is VaultV4Record {
  if (!value || typeof value !== 'object') return false;
  const v = value as VaultV4Record;
  return (
    v.version === 4 &&
    v.suite === VAULT_V4_SUITE &&
    v.kdf === 'scrypt' &&
    isValidScryptParams(v) &&
    typeof v.address === 'string' &&
    [v.salt, v.deviceKeyId, v.kemKeyId, v.kemCiphertext, v.wrapNonce, v.wrappedDek, v.vaultNonce, v.ciphertext].every(
      (x) => typeof x === 'string' && x.length > 0,
    )
  );
}

/** The slow step. Callers that need to verify right after sealing pass the result back in to avoid a second run. */
export async function deriveV4PinKey(pin: string, saltHex: string, params: ScryptParams): Promise<Uint8Array> {
  return scryptKey(pin, hexToBytes(saltHex), params, KEY_LEN);
}

function kek(pinKey: Uint8Array, device: DeviceKeys, kemShared: Uint8Array, aad: Uint8Array): Uint8Array {
  return hkdf(sha256, new Uint8Array([...pinKey, ...device.deviceKey, ...kemShared]), sha256(aad), KEK_INFO, KEY_LEN);
}

export type SealV4Input = {
  mnemonic: string;
  address: string;
  pin: string;
  device: DeviceKeys;
  /** Keep the vault key (PIN change, migration from v2/v3) so a biometric copy stays valid. */
  dek?: Uint8Array;
  params?: ScryptParams;
};

export async function sealVaultV4(input: SealV4Input): Promise<{ vault: VaultV4Record; dek: Uint8Array; pinKey: Uint8Array }> {
  const params = input.params ?? SCRYPT_DEFAULT;
  const salt = bytesToHex(randomBytes(16));
  const pinKey = await deriveV4PinKey(input.pin, salt, params);
  const enc = ml_kem768_x25519.encapsulate(kemPublicKey(input.device));
  const head = {
    version: 4 as const,
    address: input.address,
    suite: VAULT_V4_SUITE,
    kdf: 'scrypt' as const,
    N: params.N,
    r: params.r,
    p: params.p,
    salt,
    deviceKeyId: deviceKeyId(input.device),
    kemKeyId: kemKeyId(input.device),
    kemCiphertext: bytesToHex(enc.cipherText),
  };
  const aad = header(head);
  const dek = input.dek ?? randomBytes(KEY_LEN);
  const wrapNonce = randomBytes(NONCE_LEN);
  const vaultNonce = randomBytes(NONCE_LEN);
  const wrappedDek = gcm(kek(pinKey, input.device, enc.sharedSecret, aad), wrapNonce, aad).encrypt(dek);
  const ciphertext = gcm(dek, vaultNonce, aad).encrypt(utf8ToBytes(JSON.stringify({ mnemonic: input.mnemonic })));
  return {
    dek,
    pinKey,
    vault: {
      ...head,
      wrapNonce: bytesToHex(wrapNonce),
      wrappedDek: bytesToHex(wrappedDek),
      vaultNonce: bytesToHex(vaultNonce),
      ciphertext: bytesToHex(ciphertext),
    },
  };
}

export function openVaultV4WithDek(vault: VaultV4Record, dek: Uint8Array): OpenVault | null {
  try {
    const plain = gcm(dek, hexToBytes(vault.vaultNonce), header(vault)).decrypt(hexToBytes(vault.ciphertext));
    const parsed = JSON.parse(new TextDecoder().decode(plain)) as { mnemonic?: string };
    return parsed.mnemonic ? { mnemonic: parsed.mnemonic, address: vault.address, dek } : null;
  } catch {
    return null;
  }
}

export type OpenV4Result =
  | { ok: true; opened: OpenVault }
  | { ok: false; reason: 'wrong-pin' | 'device-keys' };

/** All three locks. Returns 'device-keys' (not a PIN failure) when this phone's secure keys are missing or different. */
export function openVaultV4WithPinKey(vault: VaultV4Record, pinKey: Uint8Array, device: DeviceKeys | null): OpenV4Result {
  if (!device || !deviceKeysMatch(vault, device)) return { ok: false, reason: 'device-keys' };
  try {
    const aad = header(vault);
    const shared = ml_kem768_x25519.decapsulate(hexToBytes(vault.kemCiphertext), device.kemSecretKey);
    const dek = gcm(kek(pinKey, device, shared, aad), hexToBytes(vault.wrapNonce), aad).decrypt(hexToBytes(vault.wrappedDek));
    const opened = openVaultV4WithDek(vault, dek);
    return opened ? { ok: true, opened } : { ok: false, reason: 'wrong-pin' };
  } catch {
    return { ok: false, reason: 'wrong-pin' };
  }
}

export async function openVaultV4(vault: VaultV4Record, pin: string, device: DeviceKeys | null): Promise<OpenV4Result> {
  if (!device || !deviceKeysMatch(vault, device)) return { ok: false, reason: 'device-keys' };
  return openVaultV4WithPinKey(vault, await deriveV4PinKey(pin, vault.salt, vault), device);
}
