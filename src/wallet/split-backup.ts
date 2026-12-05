import { gcm } from '@noble/ciphers/aes';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { combine, split } from 'shamir-secret-sharing';

import { isValidScryptParams, SCRYPT_DEFAULT, scryptKey, type ScryptParams } from './kdf';

import { pqFingerprint, signBackup, verifyBackup, type SignedBackup } from './pq-vault';
import { loadPqSecrets, openVaultWithDek, parseStoredVault, pbkdf2Async, VAULT_KDF_ITERATIONS } from './vault-crypto';
import type { VaultV2Record } from './vault-crypto';

/**
 * LEGACY split backup v1 (made by 1.0.11). Still restorable; no longer created. See v2 below.
 * Shamir k-of-n over the VAULT KEY, never the recovery phrase.
 *
 * - The vault key (32 random bytes) is split into n shares. Fewer than k shares reveal nothing about it.
 * - Each share is encrypted for its holder with a passphrase (PBKDF2-SHA256 + AES-256-GCM) before it leaves
 *   the app, so a share file by itself is useless to anyone who finds it.
 * - The backup also carries the already-encrypted vault, signed with ML-DSA-65 so tampering is detected.
 * - The phrase is never shown, split in plaintext, logged or written to a file. On restore it only exists in memory
 *   and goes straight into the normal import flow (new PIN).
 */

export const SHARE_FORMAT = 'boredefi-share-v1' as const;
export const MIN_PASSPHRASE_LEN = 12;
export const SHARE_KDF_ITERATIONS = VAULT_KDF_ITERATIONS;

export type ShareFile = {
  format: typeof SHARE_FORMAT;
  setId: string;
  k: number;
  n: number;
  label: string;
  /** Fingerprint of the vault's post-quantum public keys, to match shares to the right backup. */
  fp: string;
  iterations: number;
  salt: string;
  nonce: string;
  ciphertext: string;
};

export type HolderInput = { label: string; passphrase: string };
export type SplitBackup = { backup: SignedBackup; shares: ShareFile[] };

function aad(s: Pick<ShareFile, 'format' | 'setId' | 'k' | 'n' | 'label' | 'fp' | 'iterations'>): Uint8Array {
  return utf8ToBytes(JSON.stringify([s.format, s.setId, s.k, s.n, s.label, s.fp, s.iterations]));
}

export function checkPassphrase(p: string): string | null {
  if (p.length < MIN_PASSPHRASE_LEN) return `Use at least ${MIN_PASSPHRASE_LEN} characters.`;
  if (/^(.)\1+$/.test(p) || new Set(p).size < 5) return 'Choose a less repetitive passphrase.';
  if (/^\d+$/.test(p)) return 'Use letters too, not only numbers.';
  return null;
}

/** @deprecated v1 format (backup file includes the PIN-wrapped vault). Kept for tests of old-backup restore. */
export async function createSplitBackup(
  vault: VaultV2Record,
  dek: Uint8Array,
  holders: HolderInput[],
  threshold = 2,
  iterations = SHARE_KDF_ITERATIONS,
): Promise<SplitBackup> {
  if (holders.length < 2 || threshold < 2 || threshold > holders.length) throw new Error('Need at least 2 holders and a threshold of 2 or more.');
  if (new Set(holders.map((h) => h.passphrase)).size !== holders.length) throw new Error('Each holder needs a different passphrase.');
  for (const h of holders) {
    const bad = checkPassphrase(h.passphrase);
    if (bad) throw new Error(bad);
  }
  const keys = loadPqSecrets(vault, dek);
  if (!keys || !vault.pq) throw new Error('Vault is not upgraded yet. Unlock once more and retry.');
  const fp = pqFingerprint(vault.pq.kemPublicKey, vault.pq.dsaPublicKey);
  const setId = bytesToHex(randomBytes(8));
  const raw = await split(dek, holders.length, threshold);
  const shares: ShareFile[] = [];
  for (let i = 0; i < holders.length; i += 1) {
    const salt = randomBytes(16);
    const nonce = randomBytes(12);
    const head = { format: SHARE_FORMAT, setId, k: threshold, n: holders.length, label: holders[i].label.slice(0, 40), fp, iterations };
    const key = await pbkdf2Async(holders[i].passphrase, salt, iterations, 32, 'sha256');
    const ct = gcm(key, nonce, aad(head)).encrypt(raw[i]);
    shares.push({ ...head, salt: bytesToHex(salt), nonce: bytesToHex(nonce), ciphertext: bytesToHex(ct) });
  }
  const backup = signBackup(bytesToHex(utf8ToBytes(JSON.stringify(vault))), keys.dsaSecretKey, keys.dsaPublicKey);
  return { backup, shares };
}

export function parseShareFile(text: string): ShareFile | null {
  try {
    const s = JSON.parse(text) as ShareFile;
    if (s.format !== SHARE_FORMAT || !s.setId || !s.salt || !s.nonce || !s.ciphertext || !s.fp) return null;
    if (!Number.isInteger(s.k) || !Number.isInteger(s.n) || s.k < 2 || s.k > s.n || !Number.isInteger(s.iterations) || s.iterations < 1000) return null;
    return s;
  } catch {
    return null;
  }
}

export function parseBackupFile(text: string): SignedBackup | null {
  try {
    const b = JSON.parse(text) as SignedBackup;
    return b.format === 'boredefi-backup-v1' && b.payload && b.signature && b.signerPublicKey ? b : null;
  } catch {
    return null;
  }
}

export async function decryptShare(share: ShareFile, passphrase: string): Promise<Uint8Array | null> {
  try {
    const key = await pbkdf2Async(passphrase, hexToBytes(share.salt), share.iterations, 32, 'sha256');
    return gcm(key, hexToBytes(share.nonce), aad(share)).decrypt(hexToBytes(share.ciphertext));
  } catch {
    return null;
  }
}

export type RestoreResult = { ok: true; mnemonic: string; address: string } | { ok: false; error: string };

/** Rebuild the wallet from the signed backup plus k decrypted shares. The phrase stays in memory only. */
export async function restoreFromShares(
  backup: SignedBackup,
  shares: { file: ShareFile; passphrase: string }[],
): Promise<RestoreResult> {
  if (!verifyBackup(backup)) return { ok: false, error: 'Backup file failed its signature check. It may be damaged or altered.' };
  let vault: VaultV2Record | null = null;
  try {
    const parsed = parseStoredVault(JSON.parse(new TextDecoder().decode(hexToBytes(backup.payload))));
    vault = parsed && parsed.version === 2 ? parsed : null;
  } catch {
    vault = null;
  }
  if (!vault || !vault.pq) return { ok: false, error: 'Backup file is not a BoreDefi vault backup.' };
  if (vault.pq.dsaPublicKey !== backup.signerPublicKey) return { ok: false, error: 'Backup signer does not match the vault.' };
  const fp = pqFingerprint(vault.pq.kemPublicKey, vault.pq.dsaPublicKey);
  const need = shares[0]?.file.k ?? 2;
  const seen = new Set<string>();
  const plain: Uint8Array[] = [];
  for (const { file, passphrase } of shares) {
    if (file.fp !== fp || file.setId !== shares[0].file.setId) return { ok: false, error: 'These shares belong to a different backup.' };
    if (seen.has(file.ciphertext)) return { ok: false, error: 'The same share was added twice.' };
    seen.add(file.ciphertext);
    const dec = await decryptShare(file, passphrase);
    if (!dec) return { ok: false, error: `Wrong passphrase or damaged share${file.label ? ` (${file.label})` : ''}.` };
    plain.push(dec);
  }
  if (plain.length < need) return { ok: false, error: `Need ${need} shares, have ${plain.length}.` };
  try {
    const dek = await combine(plain);
    const opened = openVaultWithDek(vault, dek);
    return { ok: true, mnemonic: opened.mnemonic, address: opened.address };
  } catch {
    return { ok: false, error: 'Those shares do not open this backup.' };
  }
}

// ---- Split backup v2 (current) ---------------------------------------------------------------------------------
//
// What changed from v1, and why: a v1 backup file carried the whole stored vault, including the PIN-wrapped vault
// key, so the file alone could be attacked by guessing the 6-digit PIN. A v2 backup file holds ONLY the recovery
// phrase encrypted under a fresh random backup key that exists nowhere except as Shamir shares. No PIN, no vault
// key, no device secret is in it. Opening it needs 2 of the 3 shares AND each share's passphrase.
//
// - Shares are encrypted with scrypt (memory-hard) + AES-256-GCM, bound to the backup by AAD.
// - The backup file is signed with a one-off ML-DSA-65 key. The fingerprint of that key is sealed inside every
//   share (authenticated), so a swapped or edited backup file is caught when the shares are opened.

export const BACKUP_FORMAT_V2 = 'boredefi-backup-v2' as const;
export const SHARE_FORMAT_V2 = 'boredefi-share-v2' as const;
export const SHARE_SCRYPT: ScryptParams = SCRYPT_DEFAULT;

export type BackupFileV2 = {
  format: typeof BACKUP_FORMAT_V2;
  setId: string;
  k: number;
  n: number;
  address: string;
  createdAt: number;
  nonce: string;
  ciphertext: string;
  signerPublicKey: string;
  signature: string;
};

export type ShareFileV2 = {
  format: typeof SHARE_FORMAT_V2;
  setId: string;
  k: number;
  n: number;
  label: string;
  /** SHA-256 of the backup's ML-DSA public key. */
  fp: string;
  kdf: 'scrypt';
  N: number;
  r: number;
  p: number;
  salt: string;
  nonce: string;
  ciphertext: string;
};

function v2BackupHead(b: Omit<BackupFileV2, 'nonce' | 'ciphertext' | 'signature'>): Uint8Array {
  return utf8ToBytes(JSON.stringify([b.format, b.setId, b.k, b.n, b.address, b.createdAt, b.signerPublicKey]));
}

function v2SignedBytes(b: Omit<BackupFileV2, 'signature'>): Uint8Array {
  return utf8ToBytes(JSON.stringify(['boredefi/backup/v2', b.format, b.setId, b.k, b.n, b.address, b.createdAt, b.signerPublicKey, b.nonce, b.ciphertext]));
}

function v2ShareAad(s: Pick<ShareFileV2, 'format' | 'setId' | 'k' | 'n' | 'label' | 'fp' | 'kdf' | 'N' | 'r' | 'p'>): Uint8Array {
  return utf8ToBytes(JSON.stringify([s.format, s.setId, s.k, s.n, s.label, s.fp, s.kdf, s.N, s.r, s.p]));
}

/** Generated passphrase: 20 characters from an unambiguous 31-symbol alphabet (about 99 bits), shown as 5 groups of 4. */
const PASS_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 31 symbols, no 0/O/1/I/L
export function generatePassphrase(groups = 5): string {
  const out: string[] = [];
  while (out.length < groups * 4) {
    for (const b of randomBytes(32)) {
      if (b < 248 && out.length < groups * 4) out.push(PASS_ALPHABET[b % 31]);
    }
  }
  const parts: string[] = [];
  for (let i = 0; i < out.length; i += 4) parts.push(out.slice(i, i + 4).join(''));
  return parts.join('-');
}

export async function createSplitBackupV2(
  input: { mnemonic: string; address: string },
  holders: HolderInput[],
  threshold = 2,
  params: ScryptParams = SHARE_SCRYPT,
  createdAt = Date.now(),
): Promise<{ backup: BackupFileV2; shares: ShareFileV2[] }> {
  if (holders.length < 2 || threshold < 2 || threshold > holders.length) throw new Error('Need at least 2 holders and a threshold of 2 or more.');
  if (new Set(holders.map((h) => h.passphrase)).size !== holders.length) throw new Error('Each holder needs a different passphrase.');
  for (const h of holders) {
    const bad = checkPassphrase(h.passphrase);
    if (bad) throw new Error(bad);
  }
  const backupKey = randomBytes(32);
  const signer = ml_dsa65.keygen();
  const signerPublicKey = bytesToHex(signer.publicKey);
  const fp = bytesToHex(sha256(signer.publicKey));
  const head = { format: BACKUP_FORMAT_V2, setId: bytesToHex(randomBytes(8)), k: threshold, n: holders.length, address: input.address, createdAt, signerPublicKey };
  const nonce = randomBytes(12);
  const ciphertext = gcm(backupKey, nonce, v2BackupHead(head)).encrypt(utf8ToBytes(JSON.stringify({ mnemonic: input.mnemonic, address: input.address })));
  const unsigned = { ...head, nonce: bytesToHex(nonce), ciphertext: bytesToHex(ciphertext) };
  const backup: BackupFileV2 = { ...unsigned, signature: bytesToHex(ml_dsa65.sign(v2SignedBytes(unsigned), signer.secretKey)) };

  const raw = await split(backupKey, holders.length, threshold);
  const shares: ShareFileV2[] = [];
  for (let i = 0; i < holders.length; i += 1) {
    const salt = randomBytes(16);
    const shareNonce = randomBytes(12);
    const sh = { format: SHARE_FORMAT_V2, setId: head.setId, k: threshold, n: holders.length, label: holders[i].label.slice(0, 40), fp, kdf: 'scrypt' as const, ...params };
    const key = await scryptKey(holders[i].passphrase, salt, params);
    shares.push({ ...sh, salt: bytesToHex(salt), nonce: bytesToHex(shareNonce), ciphertext: bytesToHex(gcm(key, shareNonce, v2ShareAad(sh)).encrypt(raw[i])) });
  }
  return { backup, shares };
}

export function parseBackupFileV2(text: string): BackupFileV2 | null {
  try {
    const b = JSON.parse(text) as BackupFileV2;
    if (b.format !== BACKUP_FORMAT_V2 || !b.setId || !b.nonce || !b.ciphertext || !b.signature || !b.signerPublicKey) return null;
    if (!Number.isInteger(b.k) || !Number.isInteger(b.n) || b.k < 2 || b.k > b.n) return null;
    return b;
  } catch {
    return null;
  }
}

export function parseShareFileV2(text: string): ShareFileV2 | null {
  try {
    const s = JSON.parse(text) as ShareFileV2;
    if (s.format !== SHARE_FORMAT_V2 || !s.setId || !s.salt || !s.nonce || !s.ciphertext || !s.fp || s.kdf !== 'scrypt') return null;
    if (!Number.isInteger(s.k) || !Number.isInteger(s.n) || s.k < 2 || s.k > s.n || !isValidScryptParams(s)) return null;
    return s;
  } catch {
    return null;
  }
}

export function verifyBackupV2(b: BackupFileV2): boolean {
  try {
    const { signature, ...rest } = b;
    return ml_dsa65.verify(hexToBytes(signature), v2SignedBytes(rest), hexToBytes(b.signerPublicKey));
  } catch {
    return false;
  }
}

export async function decryptShareV2(share: ShareFileV2, passphrase: string): Promise<Uint8Array | null> {
  try {
    const key = await scryptKey(passphrase, hexToBytes(share.salt), share);
    return gcm(key, hexToBytes(share.nonce), v2ShareAad(share)).decrypt(hexToBytes(share.ciphertext));
  } catch {
    return null;
  }
}

export async function restoreFromSharesV2(backup: BackupFileV2, shares: { file: ShareFileV2; passphrase: string }[]): Promise<RestoreResult> {
  if (!verifyBackupV2(backup)) return { ok: false, error: 'Backup file failed its signature check. It may be damaged or altered.' };
  const fp = bytesToHex(sha256(hexToBytes(backup.signerPublicKey)));
  const seen = new Set<string>();
  const plain: Uint8Array[] = [];
  for (const { file, passphrase } of shares) {
    if (file.setId !== backup.setId || file.fp !== fp) return { ok: false, error: 'These shares belong to a different backup.' };
    if (seen.has(file.ciphertext)) return { ok: false, error: 'The same share was added twice.' };
    seen.add(file.ciphertext);
    const dec = await decryptShareV2(file, passphrase);
    if (!dec) return { ok: false, error: `Wrong passphrase or damaged share${file.label ? ` (${file.label})` : ''}.` };
    plain.push(dec);
  }
  if (plain.length < backup.k) return { ok: false, error: `Need ${backup.k} shares, have ${plain.length}.` };
  try {
    const key = await combine(plain);
    const { signature: _sig, nonce, ciphertext, ...head } = backup;
    const out = gcm(key, hexToBytes(nonce), v2BackupHead(head)).decrypt(hexToBytes(ciphertext));
    const parsed = JSON.parse(new TextDecoder().decode(out)) as { mnemonic?: string; address?: string };
    if (!parsed.mnemonic) throw new Error('empty');
    return { ok: true, mnemonic: parsed.mnemonic, address: parsed.address ?? backup.address };
  } catch {
    return { ok: false, error: 'Those shares do not open this backup.' };
  }
}

// ---- Either format ---------------------------------------------------------------------------------------------

export type AnyBackupFile = { version: 1; file: SignedBackup } | { version: 2; file: BackupFileV2 };
export type AnyShareFile = { version: 1; file: ShareFile } | { version: 2; file: ShareFileV2 };

export function parseAnyBackupFile(text: string): AnyBackupFile | null {
  const v2 = parseBackupFileV2(text);
  if (v2) return { version: 2, file: v2 };
  const v1 = parseBackupFile(text);
  return v1 ? { version: 1, file: v1 } : null;
}

export function parseAnyShareFile(text: string): AnyShareFile | null {
  const v2 = parseShareFileV2(text);
  if (v2) return { version: 2, file: v2 };
  const v1 = parseShareFile(text);
  return v1 ? { version: 1, file: v1 } : null;
}

/** Restore from either format. Old (v1) backups keep working; the app then asks for a new backup. */
export async function restoreAnyBackup(
  backup: AnyBackupFile,
  shares: { share: AnyShareFile; passphrase: string }[],
): Promise<RestoreResult & { legacy?: boolean }> {
  if (shares.some((s) => s.share.version !== backup.version)) {
    return { ok: false, error: 'These shares belong to a different backup.' };
  }
  if (backup.version === 2) {
    return restoreFromSharesV2(backup.file, shares.map((s) => ({ file: s.share.file as ShareFileV2, passphrase: s.passphrase })));
  }
  const r = await restoreFromShares(backup.file, shares.map((s) => ({ file: s.share.file as ShareFile, passphrase: s.passphrase })));
  return r.ok ? { ...r, legacy: true } : r;
}
