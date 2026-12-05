import type { HDKey } from '@scure/bip32';
import * as btc from '@scure/btc-signer';

import { BTC_NETWORK, btcKeyAt, btcPrivateKeyAt, isBtcAddress, type BtcKey } from './derive';
import type { Utxo } from './esplora';

export const DUST_SATS = 294n;
const VB_OVERHEAD = 11;
const VB_IN = 68;
const VB_OUT = 31;

export type SpendableUtxo = Utxo & { key: BtcKey };
export type FeeChoice = 'fast' | 'normal' | 'slow';

export function estimateVbytes(inputs: number, outputs: number): number {
  return VB_OVERHEAD + inputs * VB_IN + outputs * VB_OUT;
}

export type Plan = { inputs: SpendableUtxo[]; amount: bigint; fee: bigint; change: bigint; vbytes: number; rate: number };

/** Largest-first selection. Throws plain-words errors. Change under dust is added to the fee. */
export function planSend(utxos: SpendableUtxo[], to: string, amount: bigint, rate: number): Plan {
  if (!isBtcAddress(to)) throw new Error('That is not a valid Bitcoin address.');
  if (amount < DUST_SATS) throw new Error('Amount is too small to send (dust).');
  if (!Number.isFinite(rate) || rate < 1) throw new Error('Fee rate must be at least 1 sat/vB.');
  const sorted = [...utxos].sort((a, b) => (a.value < b.value ? 1 : -1));
  const picked: SpendableUtxo[] = [];
  let total = 0n;
  for (const u of sorted) {
    picked.push(u);
    total += u.value;
    const feeWithChange = BigInt(Math.ceil(estimateVbytes(picked.length, 2) * rate));
    if (total >= amount + feeWithChange) {
      const change = total - amount - feeWithChange;
      if (change >= DUST_SATS) return { inputs: picked, amount, fee: feeWithChange, change, vbytes: estimateVbytes(picked.length, 2), rate };
      const feeNoChange = BigInt(Math.ceil(estimateVbytes(picked.length, 1) * rate));
      if (total >= amount + feeNoChange) return { inputs: picked, amount, fee: total - amount, change: 0n, vbytes: estimateVbytes(picked.length, 1), rate };
    }
  }
  throw new Error('Not enough Bitcoin to cover the amount and the network fee.');
}

/** Move everything to one address (used to migrate off reused / exposed addresses). Fee comes out of the total. */
export function planSweep(utxos: SpendableUtxo[], to: string, rate: number): Plan {
  if (!isBtcAddress(to)) throw new Error('That is not a valid Bitcoin address.');
  if (utxos.length === 0) throw new Error('Nothing to move.');
  const total = utxos.reduce((a, u) => a + u.value, 0n);
  const vbytes = estimateVbytes(utxos.length, 1);
  const fee = BigInt(Math.ceil(vbytes * rate));
  const amount = total - fee;
  if (amount < DUST_SATS) throw new Error('Balance is too small to move at this fee.');
  return { inputs: utxos, amount, fee, change: 0n, vbytes, rate };
}

/** Build, sign and finalize. Private keys are derived one at a time and zeroed after signing. */
export function buildSignedTx(account: HDKey, plan: Plan, to: string, changeKey: BtcKey): { hex: string; txid: string } {
  const tx = new btc.Transaction();
  for (const u of plan.inputs) {
    tx.addInput({ txid: u.txid, index: u.vout, witnessUtxo: { script: u.key.script, amount: u.value } });
  }
  tx.addOutputAddress(to, plan.amount, BTC_NETWORK);
  if (plan.change > 0n) tx.addOutputAddress(changeKey.address, plan.change, BTC_NETWORK);
  plan.inputs.forEach((u, i) => {
    const priv = btcPrivateKeyAt(account, u.key.index, u.key.change);
    try {
      tx.signIdx(priv, i);
    } finally {
      priv.fill(0);
    }
  });
  tx.finalize();
  return { hex: tx.hex, txid: tx.id };
}

export { btcKeyAt };

/**
 * Coins that a send leaves behind on the addresses it spends from. Spending reveals an address's public key, so
 * anything still sitting there is now on an exposed address: the app offers to sweep it to a fresh address.
 */
export function leftoverOnSpentAddresses(all: SpendableUtxo[], plan: Plan): { addresses: string[]; sats: bigint } {
  const spentAddrs = new Set(plan.inputs.map((u) => u.key.address));
  const spentIds = new Set(plan.inputs.map((u) => `${u.txid}:${u.vout}`));
  const left = all.filter((u) => spentAddrs.has(u.key.address) && !spentIds.has(`${u.txid}:${u.vout}`));
  return { addresses: [...new Set(left.map((u) => u.key.address))], sats: left.reduce((a, u) => a + u.value, 0n) };
}
