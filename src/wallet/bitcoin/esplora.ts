import { ESPLORA_URLS } from './config';

/** Minimal Esplora client (mempool.space and Blockstream share these paths). Free, no key. */
export type AddrStats = { funded: number; fundedSum: bigint; spent: number; spentSum: bigint; txCount: number; mempoolTx: number };
export type Utxo = { txid: string; vout: number; value: bigint; confirmed: boolean };
export type BtcTx = { txid: string; confirmed: boolean; time: number | null; vin: { addr: string | null; value: bigint }[]; vout: { addr: string | null; value: bigint }[] };
export type FeeRates = { fast: number; normal: number; slow: number };

type F = (url: string, init?: { method?: string; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> }>;
const TIMEOUT = 8000;

async function withTimeout<T>(run: (signal: AbortSignal | undefined) => Promise<T>): Promise<T> {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), TIMEOUT) : null;
  try {
    return await run(ctrl?.signal);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function tryAll<T>(path: string, read: (r: Awaited<ReturnType<F>>) => Promise<T>, fetchImpl: F, bases: string[], init?: { method?: string; body?: string }): Promise<T> {
  let last: unknown;
  for (const base of bases) {
    try {
      return await withTimeout(async (signal) => {
        const r = await fetchImpl(`${base}${path}`, { ...init, signal });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return read(r);
      });
    } catch (e) {
      last = e;
    }
  }
  throw last instanceof Error ? last : new Error('Bitcoin network unavailable.');
}

export function createEsplora(fetchImpl: F = fetch as unknown as F, bases: string[] = ESPLORA_URLS) {
  const json = async <T>(path: string) => tryAll<T>(path, async (r) => (await r.json()) as T, fetchImpl, bases);
  return {
    async addressStats(addr: string): Promise<AddrStats> {
      const a = await json<{ chain_stats: Record<string, number>; mempool_stats: Record<string, number> }>(`/address/${addr}`);
      const c = a.chain_stats, m = a.mempool_stats;
      return {
        funded: c.funded_txo_count + m.funded_txo_count,
        fundedSum: BigInt(c.funded_txo_sum + m.funded_txo_sum),
        spent: c.spent_txo_count + m.spent_txo_count,
        spentSum: BigInt(c.spent_txo_sum + m.spent_txo_sum),
        txCount: c.tx_count + m.tx_count,
        mempoolTx: m.tx_count,
      };
    },
    async utxos(addr: string): Promise<Utxo[]> {
      const rows = await json<{ txid: string; vout: number; value: number; status: { confirmed: boolean } }[]>(`/address/${addr}/utxo`);
      return rows.map((u) => ({ txid: u.txid, vout: u.vout, value: BigInt(u.value), confirmed: u.status.confirmed }));
    },
    async txs(addr: string): Promise<BtcTx[]> {
      const rows = await json<{ txid: string; status: { confirmed: boolean; block_time?: number }; vin: { prevout?: { scriptpubkey_address?: string; value: number } }[]; vout: { scriptpubkey_address?: string; value: number }[] }[]>(`/address/${addr}/txs`);
      return rows.map((t) => ({
        txid: t.txid,
        confirmed: t.status.confirmed,
        time: t.status.block_time ?? null,
        vin: t.vin.map((v) => ({ addr: v.prevout?.scriptpubkey_address ?? null, value: BigInt(v.prevout?.value ?? 0) })),
        vout: t.vout.map((v) => ({ addr: v.scriptpubkey_address ?? null, value: BigInt(v.value) })),
      }));
    },
    async feeRates(): Promise<FeeRates> {
      const f = await tryAll<{ fastestFee: number; halfHourFee: number; hourFee: number }>('/v1/fees/recommended', async (r) => (await r.json()) as never, fetchImpl, bases.slice(0, 1)).catch(async () => {
        const e = await json<Record<string, number>>('/fee-estimates');
        return { fastestFee: e['1'] ?? 5, halfHourFee: e['3'] ?? 3, hourFee: e['6'] ?? 2 };
      });
      return { fast: Math.max(1, Math.ceil(f.fastestFee)), normal: Math.max(1, Math.ceil(f.halfHourFee)), slow: Math.max(1, Math.ceil(f.hourFee)) };
    },
    async broadcast(hex: string): Promise<string> {
      return tryAll<string>('/tx', async (r) => (await r.text()).trim(), fetchImpl, bases, { method: 'POST', body: hex });
    },
  };
}
export type Esplora = ReturnType<typeof createEsplora>;
