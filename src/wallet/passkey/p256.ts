import { p256 } from '@noble/curves/p256';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

/** Uncompressed SEC1 public key: 0x04 || x || y (65 bytes). */
export type P256PublicKey = {
  uncompressedHex: string;
  x: string;
  y: string;
};

export type P256Keypair = {
  privateKeyHex: string;
  publicKey: P256PublicKey;
};

export function parsePublicKey(uncompressedHex: string): P256PublicKey {
  const hex = uncompressedHex.startsWith('0x') ? uncompressedHex.slice(2) : uncompressedHex;
  const bytes = hexToBytes(hex);
  if (bytes.length !== 65 || bytes[0] !== 0x04) {
    throw new Error('Passkey public key must be an uncompressed P-256 point.');
  }
  return {
    uncompressedHex: `0x${hex.toLowerCase()}`,
    x: `0x${hex.slice(2, 66).toLowerCase()}`,
    y: `0x${hex.slice(66).toLowerCase()}`,
  };
}

export function publicKeyFromPrivate(privateKeyHex: string): P256PublicKey {
  const priv = hexToBytes(strip0x(privateKeyHex));
  const pub = p256.getPublicKey(priv, false);
  return parsePublicKey(bytesToHex(pub));
}

export function generateP256Keypair(): P256Keypair {
  const priv = p256.utils.randomPrivateKey();
  const privateKeyHex = bytesToHex(priv);
  return { privateKeyHex, publicKey: publicKeyFromPrivate(privateKeyHex) };
}

export function sha256Bytes(data: Uint8Array): Uint8Array {
  return sha256(data);
}

export function sha256Hex(data: Uint8Array): string {
  return `0x${bytesToHex(sha256(data))}`;
}

/** Compact 64-byte (r||s) ECDSA signature, hex with 0x. Low-S normalized by noble. */
export function signP256(digest32: Uint8Array, privateKeyHex: string): string {
  if (digest32.length !== 32) {
    throw new Error('P-256 digest must be 32 bytes.');
  }
  const sig = p256.sign(digest32, hexToBytes(strip0x(privateKeyHex)));
  return `0x${bytesToHex(sig.toCompactRawBytes())}`;
}

export function verifyP256(digest32: Uint8Array, signatureHex: string, publicKey: P256PublicKey): boolean {
  try {
    const sig = hexToBytes(strip0x(signatureHex));
    if (sig.length !== 64) {
      return false;
    }
    return p256.verify(sig, digest32, hexToBytes(strip0x(publicKey.uncompressedHex)));
  } catch {
    return false;
  }
}

export function credentialIdFromPublicKey(publicKey: P256PublicKey): string {
  return sha256Hex(hexToBytes(strip0x(publicKey.uncompressedHex)));
}

function strip0x(value: string): string {
  return value.startsWith('0x') || value.startsWith('0X') ? value.slice(2) : value;
}
