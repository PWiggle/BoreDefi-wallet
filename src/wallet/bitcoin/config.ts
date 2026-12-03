/**
 * Bitcoin switch (same pattern as Solana). EXPO_PUBLIC_BITCOIN=1 turns it on in any build, =0 forces off,
 * unset means on only in __DEV__. Store / production builds set EXPO_PUBLIC_BITCOIN=1 (approved).
 */
const BUILD_BTC_FLAG: string | undefined = process.env.EXPO_PUBLIC_BITCOIN;
declare const __DEV__: boolean | undefined;
const IS_DEV = typeof __DEV__ !== 'undefined' && __DEV__ === true;

export function bitcoinEnabled(flag: string | undefined, dev: boolean): boolean {
  const v = flag?.trim();
  if (v === '1' || v === 'true') return true;
  if (v === '0' || v === 'false') return false;
  return dev;
}

export const BITCOIN_ENABLED = bitcoinEnabled(BUILD_BTC_FLAG, IS_DEV);

/** Free public Esplora APIs, no key. First that answers wins. */
export const ESPLORA_URLS = ['https://mempool.space/api', 'https://blockstream.info/api'];
