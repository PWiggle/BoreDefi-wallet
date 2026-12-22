import { assertProtectedClearance } from '../protected-guard';
import { evaluateProtectedRequest } from '../protected-runtime';
import { reviewDappRequest } from '../request-review';
import { assertShieldClearance } from '../shield';

/**
 * Same Drainer Shield v2 + Vault Guard path used by classic EOA sends and WalletConnect.
 * Smart-wallet UserOperations are reviewed as eth_sendTransaction / typed-data requests
 * whose `from` / owner is the counterfactual smart-account address.
 */
export async function enforceSmartWalletGuards(input: {
  method: string;
  params: unknown[];
  chainId: number;
  owner: string;
  origin?: string | null;
  clearance?: string | null;
}): Promise<void> {
  const verdict = await evaluateProtectedRequest({
    method: input.method,
    params: input.params,
    chainId: input.chainId,
    owner: input.owner,
    simulation: 'auto',
  });
  if (verdict) {
    assertProtectedClearance(verdict, input.clearance);
  }
  if (input.method !== 'eth_accounts' && input.method !== 'eth_requestAccounts') {
    const reviewed = await reviewDappRequest({
      method: input.method,
      params: input.params,
      chainId: input.chainId,
      owner: input.owner,
      origin: input.origin,
    });
    if (reviewed.preview.shield) {
      assertShieldClearance(reviewed.preview.shield);
    }
  }
}

export function smartWalletTxParams(input: {
  from: string;
  to: string;
  value?: bigint;
  data?: string | null;
}): unknown[] {
  return [
    {
      from: input.from,
      to: input.to,
      value: input.value !== undefined ? `0x${input.value.toString(16)}` : '0x0',
      data: input.data ?? '0x',
    },
  ];
}
