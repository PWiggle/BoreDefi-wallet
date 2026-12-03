import type { HDKey } from '@scure/bip32';

import { btcKeyAt, type BtcKey } from './derive';
import type { AddrStats, BtcTx, Esplora, Utxo } from './esplora';

/** Gap limit: scan until this many unused addresses in a row. */
export const GAP_LIMIT = 10;

export type ScannedAddress = BtcKey & { stats: AddrStats; reused: boolean; pubkeyExposed: boolean; balance: bigint };
export type BtcScan = {
  receive: ScannedAddress[];
  change: ScannedAddress[];
  balance: bigint;
  /** First never-used receive index (a brand-new address every time it is asked for). */
  nextReceiveIndex: number;
  nextChangeIndex: number;
};

const used = (s: AddrStats) => s.txCount > 0;

/** An address that has SPENT has revealed its public key. Funded more than once = address reuse. */
export function classify(key: BtcKey, stats: AddrStats): ScannedAddress {
  return { ...key, stats, reused: stats.funded > 1, pubkeyExposed: stats.spent > 0, balance: stats.fundedSum - stats.spentSum };
}

async function scanChain(account: HDKey, change: boolean, api: Esplora, startAt = 0): Promise<{ list: ScannedAddress[]; next: number }> {
  const list: ScannedAddress[] = [];
  let gap = 0;
  let next = startAt;
  for (let i = 0; gap < GAP_LIMIT; i += 1) {
    const key = btcKeyAt(account, i, change);
    const stats = await api.addressStats(key.address);
    list.push(classify(key, stats));
    if (used(stats)) {
      gap = 0;
      next = i + 1;
    } else {
      gap += 1;
    }
  }
  return { list, next };
}

export async function scanAccount(account: HDKey, api: Esplora): Promise<BtcScan> {
  const r = await scanChain(account, false, api);
  const c = await scanChain(account, true, api);
  const balance = [...r.list, ...c.list].reduce((a, x) => a + x.balance, 0n);
  return { receive: r.list, change: c.list, balance, nextReceiveIndex: r.next, nextChangeIndex: c.next };
}

/** Index to show: always past the last one already shown, capped so funds can never land beyond the scan's gap limit. */
export function pickReceiveIndex(nextReceiveIndex: number, lastShown: number | null): number {
  const want = Math.max(nextReceiveIndex, (lastShown ?? -1) + 1);
  return Math.min(want, nextReceiveIndex + GAP_LIMIT - 2);
}

/** Receive address for the Nth "Receive" tap: always a new, never-used one (shownCount = how many were handed out since the last funded one). */
export function freshReceive(account: HDKey, scan: BtcScan, shownOffset: number): BtcKey {
  return btcKeyAt(account, scan.nextReceiveIndex + Math.max(0, shownOffset), false);
}

export async function history(scan: BtcScan, api: Esplora, limit = 15): Promise<BtcTx[]> {
  const addrs = [...scan.receive, ...scan.change].filter((a) => used(a.stats)).map((a) => a.address);
  const seen = new Map<string, BtcTx>();
  for (const a of addrs.slice(0, 20)) {
    for (const t of await api.txs(a)) seen.set(t.txid, t);
  }
  return [...seen.values()].sort((x, y) => (y.time ?? Number.MAX_SAFE_INTEGER) - (x.time ?? Number.MAX_SAFE_INTEGER)).slice(0, limit);
}

export async function collectUtxos(scan: BtcScan, api: Esplora): Promise<(Utxo & { key: BtcKey })[]> {
  const out: (Utxo & { key: BtcKey })[] = [];
  for (const a of [...scan.receive, ...scan.change]) {
    if (a.balance <= 0n) continue;
    for (const u of await api.utxos(a.address)) out.push({ ...u, key: a });
  }
  return out;
}

/** Net effect of a tx on this wallet: positive = received, negative = sent. */
export function netForWallet(tx: BtcTx, mine: Set<string>): bigint {
  const inn = tx.vin.filter((v) => v.addr && mine.has(v.addr)).reduce((a, v) => a + v.value, 0n);
  const out = tx.vout.filter((v) => v.addr && mine.has(v.addr)).reduce((a, v) => a + v.value, 0n);
  return out - inn;
}

export type BtcExposure = { balance: bigint; reusedAddresses: number; exposedAddresses: number; fundsOnExposed: bigint; addressesToMove: string[] };

/** Readiness inputs: addresses that reused, that revealed their public key by spending, and funds still sitting on those. */
export function summarizeBtc(scan: BtcScan): BtcExposure {
  const all = [...scan.receive, ...scan.change];
  const risky = all.filter((a) => a.balance > 0n && (a.pubkeyExposed || a.reused));
  return {
    balance: scan.balance,
    reusedAddresses: all.filter((a) => a.reused).length,
    exposedAddresses: all.filter((a) => a.pubkeyExposed).length,
    fundsOnExposed: risky.reduce((x, a) => x + a.balance, 0n),
    addressesToMove: risky.map((a) => a.address),
  };
}
