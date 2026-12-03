import { gcm } from '@noble/ciphers/aes';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';

/**
 * Post-quantum layer for the vault ("vault v3").
 *
 * Hybrid by design: the classical layer (PIN -> PBKDF2-SHA256 -> AES-256-GCM key wrap) is untouched and still
 * opens the vault. On top of it the record carries
 *   - an ML-KEM-768 + X25519 hybrid key pair (FIPS 203 + classical) and a copy of the vault key wrapped to it,
 *   - an ML-DSA-65 (FIPS 204) device identity key pair,
 *   - an ML-DSA signature over every field of the record, and
 *   - a fingerprint of both public keys sealed inside the AES-GCM payload, so swapping the PQ block is detected.
 * Secret keys are only ever stored sealed under the vault key. Nothing here sees or logs the recovery phrase.
 *
 * The record keeps `version: 2` so older builds can still read and open it (they ignore `pq`).
 */

export const PQ_SUITE = 'mlkem768-x25519+mldsa65' as const;

export type PqBlock = {
  suite: typeof PQ_SUITE;
  kemPublicKey: string;
  kemCiphertext: string;
  pqWrapNonce: string;
  pqWrappedDek: string;
  secretsNonce: string;
  sealedSecrets: string;
  dsaPublicKey: string;
  signature: string;
};

/** Fields of the v2 record that the signature covers (structural, to avoid a circular import). */
export type SignableVault = {
  address: string;
  kdf: string;
  iterations: number;
  salt: string;
  wrapNonce: string;
  wrappedDek: string;
  vaultNonce: string;
  ciphertext: string;
  pq?: PqBlock;
};

export type PqSecrets = { kemSecretKey: Uint8Array; dsaSecretKey: Uint8Array };

const KEM_SK_LEN = 32;
const NONCE_LEN = 12;
const DEK_WRAP_INFO = utf8ToBytes('boredefi/pq-dek-wrap/v1');
const SIG_DOMAIN = 'boredefi/vault-pq/v3';

export function isPqBlock(value: unknown): value is PqBlock {
  if (!value || typeof value !== 'object') return false;
  const b = value as PqBlock;
  return (
    b.suite === PQ_SUITE &&
    [b.kemPublicKey, b.kemCiphertext, b.pqWrapNonce, b.pqWrappedDek, b.secretsNonce, b.sealedSecrets, b.dsaPublicKey, b.signature].every(
      (x) => typeof x === 'string' && x.length > 0,
    )
  );
}

export function pqFingerprint(kemPublicKey: string, dsaPublicKey: string): string {
  return bytesToHex(sha256(new Uint8Array([...hexToBytes(kemPublicKey), ...hexToBytes(dsaPublicKey)])));
}

function signingMessage(v: SignableVault, b: Omit<PqBlock, 'signature'>): Uint8Array {
  return utf8ToBytes(
    JSON.stringify([
      SIG_DOMAIN, v.address, v.kdf, v.iterations, v.salt, v.wrapNonce, v.wrappedDek, v.vaultNonce, v.ciphertext,
      b.suite, b.kemPublicKey, b.kemCiphertext, b.pqWrapNonce, b.pqWrappedDek, b.secretsNonce, b.sealedSecrets, b.dsaPublicKey,
    ]),
  );
}

function wrapKeyFrom(sharedSecret: Uint8Array): Uint8Array {
  return hkdf(sha256, sharedSecret, undefined, DEK_WRAP_INFO, 32);
}

/** Build the PQ block for a v2 record whose vaultNonce/ciphertext already carry `pqFp` (see buildPqPayload). */
export function createPqBlock(
  vault: SignableVault,
  dek: Uint8Array,
  existing?: PqSecrets & { kemPublicKey: string; dsaPublicKey: string },
): { block: PqBlock; fingerprint: string } {
  const kem = existing
    ? { secretKey: existing.kemSecretKey, publicKey: hexToBytes(existing.kemPublicKey) }
    : ml_kem768_x25519.keygen();
  const dsa = existing
    ? { secretKey: existing.dsaSecretKey, publicKey: hexToBytes(existing.dsaPublicKey) }
    : ml_dsa65.keygen();
  const enc = ml_kem768_x25519.encapsulate(kem.publicKey);
  const pqWrapNonce = randomBytes(NONCE_LEN);
  const secretsNonce = randomBytes(NONCE_LEN);
  const pqWrappedDek = gcm(wrapKeyFrom(enc.sharedSecret), pqWrapNonce).encrypt(dek);
  const sealed = gcm(dek, secretsNonce).encrypt(new Uint8Array([...kem.secretKey, ...dsa.secretKey]));
  const partial: Omit<PqBlock, 'signature'> = {
    suite: PQ_SUITE,
    kemPublicKey: bytesToHex(kem.publicKey),
    kemCiphertext: bytesToHex(enc.cipherText),
    pqWrapNonce: bytesToHex(pqWrapNonce),
    pqWrappedDek: bytesToHex(pqWrappedDek),
    secretsNonce: bytesToHex(secretsNonce),
    sealedSecrets: bytesToHex(sealed),
    dsaPublicKey: bytesToHex(dsa.publicKey),
  };
  const signature = ml_dsa65.sign(signingMessage(vault, partial), dsa.secretKey);
  return {
    block: { ...partial, signature: bytesToHex(signature) },
    fingerprint: pqFingerprint(partial.kemPublicKey, partial.dsaPublicKey),
  };
}

/** The PQ public keys that will go in the block, so the caller can seal their fingerprint in the AES payload first. */
export function generatePqKeys(): PqSecrets & { kemPublicKey: string; dsaPublicKey: string } {
  const kem = ml_kem768_x25519.keygen();
  const dsa = ml_dsa65.keygen();
  return {
    kemSecretKey: kem.secretKey,
    dsaSecretKey: dsa.secretKey,
    kemPublicKey: bytesToHex(kem.publicKey),
    dsaPublicKey: bytesToHex(dsa.publicKey),
  };
}

/** True when the ML-DSA signature over the record is valid. */
export function verifyPqSignature(vault: SignableVault): boolean {
  try {
    const b = vault.pq;
    if (!isPqBlock(b)) return false;
    const { signature, ...rest } = b;
    return ml_dsa65.verify(hexToBytes(signature), signingMessage(vault, rest), hexToBytes(b.dsaPublicKey));
  } catch {
    return false;
  }
}

/** Signature valid AND public keys match the fingerprint sealed inside the encrypted payload. */
export function verifyPqBinding(vault: SignableVault, sealedFingerprint: string | undefined): boolean {
  const b = vault.pq;
  if (!isPqBlock(b)) return false;
  if (!sealedFingerprint || sealedFingerprint !== pqFingerprint(b.kemPublicKey, b.dsaPublicKey)) return false;
  return verifyPqSignature(vault);
}

export function openPqSecrets(vault: SignableVault, dek: Uint8Array): PqSecrets | null {
  try {
    const b = vault.pq;
    if (!isPqBlock(b)) return null;
    const raw = gcm(dek, hexToBytes(b.secretsNonce)).decrypt(hexToBytes(b.sealedSecrets));
    return { kemSecretKey: raw.slice(0, KEM_SK_LEN), dsaSecretKey: raw.slice(KEM_SK_LEN) };
  } catch {
    return null;
  }
}

/** Recover the vault key through the hybrid KEM instead of the PIN (needs the KEM secret key). */
export function unwrapDekWithKem(vault: SignableVault, kemSecretKey: Uint8Array): Uint8Array | null {
  try {
    const b = vault.pq;
    if (!isPqBlock(b)) return null;
    const ss = ml_kem768_x25519.decapsulate(hexToBytes(b.kemCiphertext), kemSecretKey);
    return gcm(wrapKeyFrom(ss), hexToBytes(b.pqWrapNonce)).decrypt(hexToBytes(b.pqWrappedDek));
  } catch {
    return null;
  }
}

// ---- Device authorization -------------------------------------------------------------------------------------

const DEVICE_AUTH_DOMAIN = 'boredefi/device-auth/v1';

export type DeviceAuthorization = { publicKey: string; signature: string };

export function signDeviceChallenge(challenge: Uint8Array, dsaSecretKey: Uint8Array, dsaPublicKey: string): DeviceAuthorization {
  const msg = new Uint8Array([...utf8ToBytes(DEVICE_AUTH_DOMAIN), ...challenge]);
  return { publicKey: dsaPublicKey, signature: bytesToHex(ml_dsa65.sign(msg, dsaSecretKey)) };
}

export function verifyDeviceChallenge(challenge: Uint8Array, auth: DeviceAuthorization): boolean {
  try {
    const msg = new Uint8Array([...utf8ToBytes(DEVICE_AUTH_DOMAIN), ...challenge]);
    return ml_dsa65.verify(hexToBytes(auth.signature), msg, hexToBytes(auth.publicKey));
  } catch {
    return false;
  }
}

// ---- Signed backup files --------------------------------------------------------------------------------------

const BACKUP_DOMAIN = 'boredefi/backup/v1';

/** Backup envelope. `payload` must already be ciphertext (e.g. from sealToRecipient); this only signs it. */
export type SignedBackup = {
  format: 'boredefi-backup-v1';
  createdAt: number;
  payload: string;
  signerPublicKey: string;
  signature: string;
};

function backupMessage(createdAt: number, payload: string): Uint8Array {
  return utf8ToBytes(JSON.stringify([BACKUP_DOMAIN, createdAt, payload]));
}

export function signBackup(payloadHex: string, dsaSecretKey: Uint8Array, dsaPublicKey: string, createdAt = Date.now()): SignedBackup {
  return {
    format: 'boredefi-backup-v1',
    createdAt,
    payload: payloadHex,
    signerPublicKey: dsaPublicKey,
    signature: bytesToHex(ml_dsa65.sign(backupMessage(createdAt, payloadHex), dsaSecretKey)),
  };
}

export function verifyBackup(file: SignedBackup, expectedSignerPublicKey?: string): boolean {
  try {
    if (file.format !== 'boredefi-backup-v1') return false;
    if (expectedSignerPublicKey && expectedSignerPublicKey !== file.signerPublicKey) return false;
    return ml_dsa65.verify(hexToBytes(file.signature), backupMessage(file.createdAt, file.payload), hexToBytes(file.signerPublicKey));
  } catch {
    return false;
  }
}

/** Hybrid-encrypt bytes to a recipient's ML-KEM+X25519 public key (groundwork for Phase 2 shares). Returns hex. */
export function sealToRecipient(plaintext: Uint8Array, recipientKemPublicKey: string): string {
  const enc = ml_kem768_x25519.encapsulate(hexToBytes(recipientKemPublicKey));
  const nonce = randomBytes(NONCE_LEN);
  const ct = gcm(wrapKeyFrom(enc.sharedSecret), nonce).encrypt(plaintext);
  return bytesToHex(new Uint8Array([...enc.cipherText, ...nonce, ...ct]));
}

export function openFromRecipient(sealedHex: string, kemSecretKey: Uint8Array): Uint8Array | null {
  try {
    const raw = hexToBytes(sealedHex);
    const ctLen = 1120;
    const ss = ml_kem768_x25519.decapsulate(raw.slice(0, ctLen), kemSecretKey);
    return gcm(wrapKeyFrom(ss), raw.slice(ctLen, ctLen + NONCE_LEN)).decrypt(raw.slice(ctLen + NONCE_LEN));
  } catch {
    return null;
  }
}
