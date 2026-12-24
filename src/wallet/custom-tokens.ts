import { getAddress, isAddress } from 'ethers';

import { isChainId } from './chains';
import { isNativeTokenAddress, NATIVE_TOKEN_ADDRESS, type TokenConfig } from './tokens';

/**
 * User-imported ERC-20 tokens. Metadata is read on-chain (symbol, name, decimals).
 * Stored on this device only.
 */

export type CustomTokenRecord = {
  chainId: number;
  address: string;
  symbol: string;
  name: string;
  decimals: number;
};

export const CUSTOM_TOKEN_LIMIT = 80;

const SELECTOR = {
  name: '0x06fdde03',
  symbol: '0x95d89b41',
  decimals: '0x313ce567',
} as const;

export function customTokenKey(chainId: number, address: string): string {
  return `${chainId}:${address.toLowerCase()}`;
}

function hexToUtf8(hex: string): string {
  const clean = hex.length % 2 === 0 ? hex : `0${hex}`;
  const bytes = Uint8Array.from(clean.match(/.{2}/g)?.map((part) => Number.parseInt(part, 16)) ?? []);
  return new TextDecoder().decode(bytes).replace(/\0/g, '').trim();
}

function decodeAbiString(raw: string): string | null {
  if (!raw || raw === '0x') {
    return null;
  }
  const hex = raw.startsWith('0x') ? raw.slice(2) : raw;
  if (hex.length < 64) {
    // bytes32 symbol/name (MKR-style)
    try {
      const text = hexToUtf8(hex.padEnd(64, '0').slice(0, 64));
      return text || null;
    } catch {
      return null;
    }
  }
  try {
    const offset = Number.parseInt(hex.slice(0, 64), 16) * 2;
    if (!Number.isFinite(offset) || offset + 64 > hex.length) {
      return null;
    }
    const length = Number.parseInt(hex.slice(offset, offset + 64), 16);
    if (!Number.isFinite(length) || length <= 0 || length > 64) {
      return null;
    }
    const data = hex.slice(offset + 64, offset + 64 + length * 2);
    const text = hexToUtf8(data);
    return text || null;
  } catch {
    return null;
  }
}

function decodeDecimals(raw: string): number | null {
  if (!raw || raw === '0x') {
    return null;
  }
  try {
    const value = Number.parseInt(raw, 16);
    if (!Number.isInteger(value) || value < 0 || value > 36) {
      return null;
    }
    return value;
  } catch {
    return null;
  }
}

export function normalizeCustomToken(raw: unknown): CustomTokenRecord | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const value = raw as Partial<CustomTokenRecord>;
  if (typeof value.chainId !== 'number' || !isChainId(value.chainId)) {
    return null;
  }
  if (typeof value.address !== 'string' || !isAddress(value.address) || isNativeTokenAddress(value.address)) {
    return null;
  }
  const decimals = Number(value.decimals);
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
    return null;
  }
  const symbol = String(value.symbol ?? '').trim().slice(0, 16);
  const name = String(value.name ?? '').trim().slice(0, 48);
  if (!symbol) {
    return null;
  }
  return {
    chainId: value.chainId,
    address: getAddress(value.address),
    symbol,
    name: name || symbol,
    decimals,
  };
}

export function normalizeCustomTokens(raw: unknown): CustomTokenRecord[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const out: CustomTokenRecord[] = [];
  for (const item of raw) {
    const token = normalizeCustomToken(item);
    if (!token) {
      continue;
    }
    const key = customTokenKey(token.chainId, token.address);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(token);
    if (out.length >= CUSTOM_TOKEN_LIMIT) {
      break;
    }
  }
  return out;
}

export function customTokenToConfig(token: CustomTokenRecord): TokenConfig {
  return {
    chainId: token.chainId,
    address: token.address,
    symbol: token.symbol,
    name: token.name,
    decimals: token.decimals,
    native: false,
  };
}

export type EthCall = (to: string, data: string) => Promise<string>;

export async function readErc20Metadata(
  address: string,
  call: EthCall,
): Promise<{ ok: true; symbol: string; name: string; decimals: number } | { ok: false; reason: string }> {
  if (!isAddress(address) || isNativeTokenAddress(address) || address.toLowerCase() === NATIVE_TOKEN_ADDRESS) {
    return { ok: false, reason: 'Enter a token contract address, not a wallet or the native coin.' };
  }
  const checksum = getAddress(address);
  try {
    const [symbolRaw, nameRaw, decimalsRaw] = await Promise.all([
      call(checksum, SELECTOR.symbol),
      call(checksum, SELECTOR.name),
      call(checksum, SELECTOR.decimals),
    ]);
    const symbol = decodeAbiString(symbolRaw);
    const name = decodeAbiString(nameRaw);
    const decimals = decodeDecimals(decimalsRaw);
    if (!symbol || decimals === null) {
      return { ok: false, reason: 'That contract did not return ERC-20 symbol and decimals.' };
    }
    return { ok: true, symbol: symbol.slice(0, 16), name: (name || symbol).slice(0, 48), decimals };
  } catch {
    return { ok: false, reason: 'Could not read that token contract on this network.' };
  }
}

export function addCustomToken(
  current: readonly CustomTokenRecord[],
  token: CustomTokenRecord,
  builtinAddresses: readonly string[],
): CustomTokenRecord[] {
  const key = customTokenKey(token.chainId, token.address);
  if (builtinAddresses.some((address) => address.toLowerCase() === token.address.toLowerCase())) {
    throw new Error(`${token.symbol} is already listed on this network.`);
  }
  if (current.some((item) => customTokenKey(item.chainId, item.address) === key)) {
    throw new Error(`${token.symbol} is already imported on this network.`);
  }
  return normalizeCustomTokens([...current, token]);
}

export function removeCustomToken(
  current: readonly CustomTokenRecord[],
  chainId: number,
  address: string,
): CustomTokenRecord[] {
  const key = customTokenKey(chainId, address);
  return current.filter((item) => customTokenKey(item.chainId, item.address) !== key);
}

export function customTokensForChain(tokens: readonly CustomTokenRecord[], chainId: number): TokenConfig[] {
  return tokens.filter((item) => item.chainId === chainId).map(customTokenToConfig);
}
