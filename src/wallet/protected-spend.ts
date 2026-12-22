import { Interface } from 'ethers';

import { isNativeTokenAddress, type TokenConfig } from './tokens';
import { type ProtectedAsset } from './yuga-allowlist';
import { guardedAssetFor, guardedNativeFor, type CustomGuardedAsset } from './vault-guard';

const ERC20 = new Interface([
  'function approve(address spender, uint256 amount)',
  'function transfer(address to, uint256 amount)',
]);

/**
 * The Yuga-protected asset behind a wallet token, if any: ApeCoin on Ethereum / Arbitrum / BNB Chain, WAPE on
 * ApeChain, and native APE (the ApeChain gas token).
 */
export function protectedTokenAsset(
  token: Pick<TokenConfig, 'chainId' | 'address' | 'native'>,
  customAssets?: readonly CustomGuardedAsset[],
): ProtectedAsset | null {
  if (token.native || isNativeTokenAddress(token.address)) {
    return guardedNativeFor(token.chainId, customAssets);
  }
  return guardedAssetFor(token.chainId, token.address, customAssets);
}

export type GuardRequest = { method: 'eth_sendTransaction'; params: unknown[]; chainId: number; owner: string };

/**
 * The approve() an in-app Swap or Bridge would send for a protected token, as a guard request, so the
 * same red warning, approval block and typed-name + PIN step apply as for a dApp asking for it.
 */
export function protectedApproveRequest(
  token: Pick<TokenConfig, 'chainId' | 'address'> & { native?: boolean },
  owner: string,
  spender: string,
  amount: bigint,
): GuardRequest {
  if (isNativeSpend(token)) {
    // Native APE has no approve(): the swap/bridge sends the APE as value to the router, so check that.
    return nativeValueRequest(token.chainId, owner, spender, amount);
  }
  return {
    method: 'eth_sendTransaction',
    params: [{ from: owner, to: token.address, value: '0x0', data: ERC20.encodeFunctionData('approve', [spender, amount]) }],
    chainId: token.chainId,
    owner,
  };
}

/** The ERC-20 transfer() a Send would broadcast, as a guard request. Also the exact calldata sent. */
export function erc20TransferData(to: string, amount: bigint): string {
  return ERC20.encodeFunctionData('transfer', [to, amount]);
}

export function protectedTransferRequest(
  token: Pick<TokenConfig, 'chainId' | 'address'> & { native?: boolean },
  owner: string,
  to: string,
  amount: bigint,
): GuardRequest {
  if (isNativeSpend(token)) {
    return nativeValueRequest(token.chainId, owner, to, amount);
  }
  return {
    method: 'eth_sendTransaction',
    params: [{ from: owner, to: token.address, value: '0x0', data: erc20TransferData(to, amount) }],
    chainId: token.chainId,
    owner,
  };
}

function isNativeSpend(token: Pick<TokenConfig, 'address'> & { native?: boolean }): boolean {
  return Boolean(token.native) || isNativeTokenAddress(token.address);
}

/** A plain native-value transaction (APE on ApeChain) as a guard request. */
function nativeValueRequest(chainId: number, owner: string, to: string, amount: bigint): GuardRequest {
  return {
    method: 'eth_sendTransaction',
    params: [{ from: owner, to, value: `0x${amount.toString(16)}`, data: '0x' }],
    chainId,
    owner,
  };
}
