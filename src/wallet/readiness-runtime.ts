import { CHAIN_LIST } from './chains';
import { readWithFallback } from './rpc';
import { getAccountSummary } from './solana/rpc';

/** Network side of the readiness check: free public RPC reads only (account nonce per EVM chain, Solana account exists). */
export async function fetchEvmNonces(address: string): Promise<Record<number, number | null>> {
  const out: Record<number, number | null> = {};
  await Promise.all(
    CHAIN_LIST.map(async (c) => {
      try {
        out[c.id] = await readWithFallback(c.id, (p) => p.getTransactionCount(address, 'latest'));
      } catch {
        out[c.id] = null;
      }
    }),
  );
  return out;
}

export async function fetchSolanaUsed(address: string): Promise<boolean | null> {
  try {
    return (await getAccountSummary(address)).exists;
  } catch {
    return null;
  }
}
