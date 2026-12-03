import { HDKey } from '@scure/bip32';
import * as btc from '@scure/btc-signer';

/** BIP84 native segwit (bc1q...) from the wallet's own BIP39 seed: m/84'/0'/0'/{0 receive | 1 change}/i. */
export const BTC_ACCOUNT_PATH = "m/84'/0'/0'";
export const BTC_NETWORK = btc.NETWORK; // mainnet

export type BtcKey = { address: string; script: Uint8Array; publicKey: Uint8Array; index: number; change: boolean; path: string };

export function btcAccount(seed: Uint8Array): HDKey {
  return HDKey.fromMasterSeed(seed).derive(BTC_ACCOUNT_PATH);
}

export function btcKeyAt(account: HDKey, index: number, change = false): BtcKey {
  const node = account.derive(`m/${change ? 1 : 0}/${index}`);
  if (!node.publicKey) throw new Error('Could not derive Bitcoin key.');
  const pay = btc.p2wpkh(node.publicKey, BTC_NETWORK);
  return { address: pay.address!, script: pay.script, publicKey: node.publicKey, index, change, path: `${BTC_ACCOUNT_PATH}/${change ? 1 : 0}/${index}` };
}

/** Private key for signing only. Caller must drop it right after use. */
export function btcPrivateKeyAt(account: HDKey, index: number, change = false): Uint8Array {
  const node = account.derive(`m/${change ? 1 : 0}/${index}`);
  if (!node.privateKey) throw new Error('Could not derive Bitcoin key.');
  return node.privateKey;
}

export function isBtcAddress(addr: string): boolean {
  try {
    btc.Address(BTC_NETWORK).decode(addr);
    return true;
  } catch {
    return false;
  }
}
