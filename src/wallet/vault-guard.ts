import { getAddress, isAddress } from 'ethers';

import { isChainId, type ChainId } from './chains';
import {
  protectedAssetFor,
  protectedNativeFor,
  type ProtectedAsset,
  type ProtectedStandard,
} from './yuga-allowlist';

/**
 * Customizable Vault Guard: user-added NFT collections and high-value tokens, stored in the same
 * protected policy as the built-in Yuga / BAYC / ApeCoin / Yaper list. Lookups stay by (chainId, contract).
 */

export type CustomGuardStandard = 'ERC-721' | 'ERC-1155' | 'ERC-20';

export type CustomGuardedAsset = {
  key: string;
  chainId: number;
  address: string;
  standard: CustomGuardStandard;
  name: string;
  short: string;
  /** Optional ERC-20 threshold in base units (decimal string). Amounts below this skip the lock. */
  threshold: string | null;
};

export function customAssetKey(chainId: number, address: string): string {
  return `custom:${chainId}:${getAddress(address).toLowerCase()}`;
}

export function isCustomGuardKey(key: string): boolean {
  return key.startsWith('custom:');
}

export function customToProtected(asset: CustomGuardedAsset): ProtectedAsset {
  return {
    key: asset.key,
    name: asset.name,
    short: asset.short,
    chainId: asset.chainId,
    address: asset.address,
    standard: asset.standard,
    onchainName: asset.name,
    source: 'Added by you in Vault Guard',
  };
}

export function normalizeCustomAsset(raw: unknown): CustomGuardedAsset | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const value = raw as Partial<CustomGuardedAsset>;
  if (typeof value.chainId !== 'number' || !isChainId(value.chainId)) {
    return null;
  }
  if (typeof value.address !== 'string' || !isAddress(value.address)) {
    return null;
  }
  const standard = value.standard;
  if (standard !== 'ERC-721' && standard !== 'ERC-1155' && standard !== 'ERC-20') {
    return null;
  }
  const address = getAddress(value.address);
  const name = String(value.name ?? '').trim().slice(0, 48) || (standard === 'ERC-20' ? 'Guarded token' : 'Guarded collection');
  const short = String(value.short ?? name).trim().slice(0, 16) || name.slice(0, 16);
  let threshold: string | null = null;
  if (standard === 'ERC-20' && typeof value.threshold === 'string' && value.threshold.trim()) {
    try {
      const amount = BigInt(value.threshold.trim());
      if (amount > 0n) {
        threshold = amount.toString();
      }
    } catch {
      threshold = null;
    }
  }
  return {
    key: customAssetKey(value.chainId, address),
    chainId: value.chainId,
    address,
    standard,
    name,
    short,
    threshold,
  };
}

export function normalizeCustomAssets(raw: unknown): CustomGuardedAsset[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const out: CustomGuardedAsset[] = [];
  for (const item of raw) {
    const asset = normalizeCustomAsset(item);
    if (!asset || seen.has(asset.key)) {
      continue;
    }
    // Built-in Yuga / Yaper assets stay on the official list; do not duplicate them as custom.
    if (protectedAssetFor(asset.chainId, asset.address)) {
      continue;
    }
    seen.add(asset.key);
    out.push(asset);
  }
  return out.slice(0, 80);
}

export function customAssetFor(
  customAssets: readonly CustomGuardedAsset[] | undefined,
  chainId: number,
  address: string | null | undefined,
): CustomGuardedAsset | null {
  if (!address || !isAddress(address) || !customAssets?.length) {
    return null;
  }
  const key = customAssetKey(chainId, address);
  return customAssets.find((item) => item.key === key) ?? null;
}

/** Built-in Yuga / Yaper / ApeCoin first, then user-added Vault Guard assets. */
export function guardedAssetFor(
  chainId: number,
  address: string | null | undefined,
  customAssets?: readonly CustomGuardedAsset[],
): ProtectedAsset | null {
  const builtin = protectedAssetFor(chainId, address);
  if (builtin) {
    return builtin;
  }
  const custom = customAssetFor(customAssets, chainId, address);
  return custom ? customToProtected(custom) : null;
}

export function guardedNativeFor(chainId: number, customAssets?: readonly CustomGuardedAsset[]): ProtectedAsset | null {
  const builtin = protectedNativeFor(chainId);
  if (builtin) {
    return builtin;
  }
  const custom = customAssetFor(customAssets, chainId, '0x0000000000000000000000000000000000000000');
  return custom ? customToProtected(custom) : null;
}

export function addCustomAsset(
  current: readonly CustomGuardedAsset[],
  input: {
    chainId: ChainId | number;
    address: string;
    standard: CustomGuardStandard;
    name: string;
    short?: string;
    threshold?: string | null;
  },
): CustomGuardedAsset[] {
  const asset = normalizeCustomAsset({
    chainId: input.chainId,
    address: input.address,
    standard: input.standard,
    name: input.name,
    short: input.short ?? input.name,
    threshold: input.threshold ?? null,
  });
  if (!asset) {
    throw new Error('Enter a valid chain, contract address, and asset type.');
  }
  if (protectedAssetFor(asset.chainId, asset.address)) {
    throw new Error(`${protectedAssetFor(asset.chainId, asset.address)!.name} is already protected by Vault Guard.`);
  }
  const rest = current.filter((item) => item.key !== asset.key);
  return normalizeCustomAssets([...rest, asset]);
}

export function removeCustomAsset(current: readonly CustomGuardedAsset[], key: string): CustomGuardedAsset[] {
  return current.filter((item) => item.key !== key);
}

export function customThreshold(asset: CustomGuardedAsset | null | undefined): bigint | null {
  if (!asset?.threshold) {
    return null;
  }
  try {
    return BigInt(asset.threshold);
  } catch {
    return null;
  }
}

/** True when this custom token amount is below the optional high-value threshold. */
export function belowCustomThreshold(asset: CustomGuardedAsset | null | undefined, amount: bigint | null): boolean {
  const threshold = customThreshold(asset);
  if (threshold === null || amount === null) {
    return false;
  }
  return amount < threshold;
}

export function guardedAddressesLower(customAssets: readonly CustomGuardedAsset[] | undefined): Set<string> {
  return new Set((customAssets ?? []).map((item) => item.address.toLowerCase()));
}

export type { ProtectedStandard };
