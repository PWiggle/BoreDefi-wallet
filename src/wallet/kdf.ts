import { scryptAsync as nobleScryptAsync } from '@noble/hashes/scrypt';
import { utf8ToBytes } from '@noble/hashes/utils';

/**
 * scrypt (memory-hard) for the PIN and share passphrases. Native OpenSSL through react-native-quick-crypto on
 * Android and iOS (off the JS thread); noble is the fallback for web, unit tests, and a missing native module.
 * Both implement RFC 7914, so they derive the same bytes.
 */
export type ScryptParams = { N: number; r: number; p: number };

/** 32 MiB, about 0.1-0.4 s natively on a mid-range phone. Shares and the PIN both use it. */
export const SCRYPT_DEFAULT: ScryptParams = { N: 2 ** 15, r: 8, p: 1 };
/** Lowest cost a stored record may ask for (protects against a downgraded record). */
export const SCRYPT_MIN_N = 2 ** 14;

type NativeScrypt = (
  password: Uint8Array | string,
  salt: Uint8Array,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
  callback: (err: Error | null, derivedKey?: Uint8Array) => void,
) => void;

function loadNativeScrypt(): NativeScrypt | null {
  const isReactNative =
    typeof navigator !== 'undefined' && (navigator as { product?: string }).product === 'ReactNative';
  if (!isReactNative) {
    return null;
  }
  try {
    const mod = require('react-native-quick-crypto') as { scrypt?: NativeScrypt };
    return typeof mod.scrypt === 'function' ? mod.scrypt : null;
  } catch {
    return null;
  }
}

export function isValidScryptParams(p: Partial<ScryptParams> | undefined, minN = SCRYPT_MIN_N): p is ScryptParams {
  return (
    !!p &&
    Number.isInteger(p.N) &&
    Number.isInteger(p.r) &&
    Number.isInteger(p.p) &&
    (p.N as number) >= minN &&
    (p.N as number) <= 2 ** 20 &&
    ((p.N as number) & ((p.N as number) - 1)) === 0 &&
    (p.r as number) >= 1 &&
    (p.r as number) <= 32 &&
    (p.p as number) >= 1 &&
    (p.p as number) <= 4
  );
}

export async function scryptKey(
  password: string,
  salt: Uint8Array,
  params: ScryptParams = SCRYPT_DEFAULT,
  keyLen = 32,
): Promise<Uint8Array> {
  const pw = utf8ToBytes(password);
  const native = loadNativeScrypt();
  const maxmem = 128 * params.N * params.r * params.p + 16 * 1024 * 1024;
  if (native) {
    try {
      return await new Promise<Uint8Array>((resolve, reject) => {
        native(pw, Uint8Array.from(salt), keyLen, { ...params, maxmem }, (err, key) => {
          if (err || !key) {
            reject(err ?? new Error('Native scrypt returned no key'));
            return;
          }
          resolve(new Uint8Array(key));
        });
      });
    } catch {
      // fall through to noble
    }
  }
  return nobleScryptAsync(pw, salt, { ...params, dkLen: keyLen, maxmem });
}
