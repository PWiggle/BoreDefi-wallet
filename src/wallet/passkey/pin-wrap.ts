import { gcm } from '@noble/ciphers/aes';
import { bytesToHex, hexToBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils';

import { scryptKey, SCRYPT_DEFAULT, type ScryptParams } from '../kdf';

type WrappedKey = {
  v: 1;
  salt: string;
  nonce: string;
  ciphertext: string;
  N: number;
  r: number;
  p: number;
};

/** PIN-wrap a device P-256 private key when biometrics are not enrolled. The PIN is never stored. */
export async function wrapPrivateKeyWithPin(
  privateKeyHex: string,
  pin: string,
  params: ScryptParams = SCRYPT_DEFAULT,
): Promise<string> {
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const kek = await scryptKey(pin, salt, params);
  const ciphertext = gcm(kek, nonce, utf8ToBytes('boredefi/passkey/pin-wrap/v1')).encrypt(hexToBytes(strip0x(privateKeyHex)));
  const record: WrappedKey = {
    v: 1,
    salt: bytesToHex(salt),
    nonce: bytesToHex(nonce),
    ciphertext: bytesToHex(ciphertext),
    N: params.N,
    r: params.r,
    p: params.p,
  };
  return JSON.stringify(record);
}

export async function unwrapPrivateKeyWithPin(wrapped: string, pin: string): Promise<string | null> {
  try {
    const record = JSON.parse(wrapped) as WrappedKey;
    if (record.v !== 1) {
      return null;
    }
    const kek = await scryptKey(pin, hexToBytes(record.salt), { N: record.N, r: record.r, p: record.p });
    const plain = gcm(kek, hexToBytes(record.nonce), utf8ToBytes('boredefi/passkey/pin-wrap/v1')).decrypt(hexToBytes(record.ciphertext));
    return bytesToHex(plain);
  } catch {
    return null;
  }
}

function strip0x(value: string): string {
  return value.startsWith('0x') ? value.slice(2) : value;
}
