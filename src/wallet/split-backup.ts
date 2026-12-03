import { gcm } from '@noble/ciphers/aes';
import { bytesToHex, hexToBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { combine, split } from 'shamir-secret-sharing';

import { pqFingerprint, signBackup, verifyBackup, type SignedBackup } from './pq-vault';
import { loadPqSecrets, openVaultWithDek, parseStoredVault, pbkdf2Async, VAULT_KDF_ITERATIONS } from './vault-crypto';
import type { VaultV2Record } from './vault-crypto';

/**
 * Split backup (Shamir k-of-n over the VAULT KEY, never the recovery phrase).
 *
 * - The vault key (32 random bytes) is split into n shares. Fewer than k shares reveal nothing about it.
 * - Each share is encrypted for its holder with a passphrase (PBKDF2-SHA256 + AES-256-GCM) before it leaves
 *   the app, so a share file by itself is useless to anyone who finds it.
 * - The backup also carries the already-encrypted vault, signed with ML-DSA-65 so tampering is detected.
 * - The phrase is never shown, split in plaintext, logged or written to a file. On restore it only exists in memory
 *   and goes straight into the normal import flow (new PIN).
 */

export const SHARE_FORMAT = 'boredefi-share-v1' as const;
export const MIN_PASSPHRASE_LEN = 10;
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
  if (/^(.)\1+$/.test(p)) return 'Choose a less repetitive passphrase.';
  return null;
}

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
