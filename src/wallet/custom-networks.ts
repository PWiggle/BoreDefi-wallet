import { getChain, isBuiltinChainId, replaceCustomChains, tryGetChain, type ChainConfig } from './chains';

/**
 * User-added EVM networks. Stored on this device only (no keys, no seed).
 * RPCs must be public HTTPS. Localhost, private IPs, and non-HTTPS URLs are rejected.
 */

export type CustomNetworkRecord = {
  id: number;
  name: string;
  rpcUrl: string;
  symbol: string;
  explorerUrl: string;
};

export type CustomNetworkInput = {
  name: string;
  rpcUrl: string;
  chainId: string | number;
  symbol: string;
  explorerUrl?: string;
};

export const CUSTOM_NETWORK_LIMIT = 20;

const PRIVATE_HOST =
  /^(localhost|.*\.localhost|.*\.local|.*\.internal|metadata\.google\.internal)$/i;

export function parseCustomChainId(value: string | number): number | null {
  const raw = typeof value === 'number' ? String(value) : value.trim();
  if (!raw) {
    return null;
  }
  let numeric: number;
  if (/^0x[0-9a-fA-F]+$/.test(raw)) {
    numeric = Number.parseInt(raw, 16);
  } else if (/^\d+$/.test(raw)) {
    numeric = Number(raw);
  } else {
    return null;
  }
  if (!Number.isInteger(numeric) || numeric <= 0 || numeric > 2_147_483_647) {
    return null;
  }
  return numeric;
}

function ipv4Octets(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const octets = parts.map((part) => Number(part));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return octets;
}

function isPrivateIpv4(host: string): boolean {
  const octets = ipv4Octets(host);
  if (!octets) {
    return false;
  }
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) {
    return true;
  }
  if (a === 169 && b === 254) {
    return true;
  }
  if (a === 172 && b !== undefined && b >= 16 && b <= 31) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }
  if (a === 100 && b !== undefined && b >= 64 && b <= 127) {
    return true;
  }
  return false;
}

function isPrivateIpv6(host: string): boolean {
  const value = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (value === '::1' || value === '::') {
    return true;
  }
  if (value.startsWith('fc') || value.startsWith('fd') || value.startsWith('fe80')) {
    return true;
  }
  return false;
}

export function validateCustomRpcUrl(raw: string): { ok: true; url: string } | { ok: false; reason: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, reason: 'Enter an HTTPS RPC URL.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'Enter a valid HTTPS RPC URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'RPC URLs must start with https://.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'RPC URLs cannot include a username or password.' };
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!host) {
    return { ok: false, reason: 'Enter a valid HTTPS RPC URL.' };
  }
  if (PRIVATE_HOST.test(host) || isPrivateIpv4(host) || isPrivateIpv6(host) || host.includes(':')) {
    return { ok: false, reason: 'RPC URLs cannot point at localhost or a private network.' };
  }
  if (!host.includes('.')) {
    return { ok: false, reason: 'RPC URLs must use a public hostname.' };
  }
  return { ok: true, url: parsed.toString().replace(/\/$/, '') === 'https:' ? trimmed : parsed.href.replace(/\/$/, '') };
}

export function validateExplorerUrl(raw: string | undefined): { ok: true; url: string } | { ok: false; reason: string } {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) {
    return { ok: true, url: '' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'Block explorer URL must be a valid https:// link.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Block explorer URL must start with https://.' };
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (PRIVATE_HOST.test(host) || isPrivateIpv4(host) || isPrivateIpv6(host)) {
    return { ok: false, reason: 'Block explorer URL cannot point at localhost or a private network.' };
  }
  return { ok: true, url: parsed.href.replace(/\/$/, '') };
}

function cleanName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').slice(0, 32);
}

function cleanSymbol(value: string): string {
  return value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11);
}

export function validateCustomNetworkInput(
  input: CustomNetworkInput,
  options: { existingIds?: readonly number[]; editingId?: number } = {},
): { ok: true; record: CustomNetworkRecord } | { ok: false; reason: string } {
  const name = cleanName(input.name);
  if (name.length < 2) {
    return { ok: false, reason: 'Enter a network name.' };
  }
  const symbol = cleanSymbol(input.symbol);
  if (!symbol) {
    return { ok: false, reason: 'Enter a currency symbol, such as ETH.' };
  }
  const chainId = parseCustomChainId(input.chainId);
  if (chainId === null) {
    return { ok: false, reason: 'Enter a numeric chain ID.' };
  }
  if (isBuiltinChainId(chainId)) {
    return { ok: false, reason: `Chain ID ${chainId} is already a built-in BoreDefi network and cannot be overwritten.` };
  }
  const existing = options.existingIds ?? [];
  if (existing.includes(chainId) && options.editingId !== chainId) {
    return { ok: false, reason: `A custom network with chain ID ${chainId} is already saved.` };
  }
  const rpc = validateCustomRpcUrl(input.rpcUrl);
  if (!rpc.ok) {
    return rpc;
  }
  const explorer = validateExplorerUrl(input.explorerUrl);
  if (!explorer.ok) {
    return explorer;
  }
  return {
    ok: true,
    record: {
      id: chainId,
      name,
      rpcUrl: rpc.url,
      symbol,
      explorerUrl: explorer.url,
    },
  };
}

export function customNetworkToChain(record: CustomNetworkRecord): ChainConfig {
  const explorer = record.explorerUrl;
  return {
    id: record.id,
    name: record.name,
    symbol: record.symbol,
    decimals: 18,
    rpcUrl: record.rpcUrl,
    rpcUrls: [record.rpcUrl],
    explorerTx: explorer ? `${explorer}/tx/` : '',
    explorerAddress: explorer ? `${explorer}/address/` : '',
    activityUrl: '',
    custom: true,
  };
}

export function normalizeCustomNetworks(raw: unknown): CustomNetworkRecord[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<number>();
  const out: CustomNetworkRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const value = item as Partial<CustomNetworkRecord>;
    const checked = validateCustomNetworkInput(
      {
        name: String(value.name ?? ''),
        rpcUrl: String(value.rpcUrl ?? ''),
        chainId: value.id ?? '',
        symbol: String(value.symbol ?? ''),
        explorerUrl: String(value.explorerUrl ?? ''),
      },
      { existingIds: [...seen] },
    );
    if (!checked.ok || seen.has(checked.record.id)) {
      continue;
    }
    seen.add(checked.record.id);
    out.push(checked.record);
    if (out.length >= CUSTOM_NETWORK_LIMIT) {
      break;
    }
  }
  return out;
}

export function applyCustomNetworks(records: readonly CustomNetworkRecord[]): void {
  replaceCustomChains(records.map(customNetworkToChain));
}

export function parseRpcChainId(result: unknown): number | null {
  if (typeof result === 'number' && Number.isInteger(result) && result > 0) {
    return result;
  }
  if (typeof result !== 'string' || !result) {
    return null;
  }
  const numeric = result.startsWith('0x') || result.startsWith('0X') ? Number.parseInt(result, 16) : Number(result);
  return Number.isInteger(numeric) && numeric > 0 ? numeric : null;
}

/** Ask the RPC for eth_chainId and require it to match the chain ID the user typed. */
export async function verifyRpcChainId(
  rpcUrl: string,
  expectedChainId: number,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; chainId: number } | { ok: false; reason: string }> {
  const rpc = validateCustomRpcUrl(rpcUrl);
  if (!rpc.ok) {
    return rpc;
  }
  try {
    const response = await fetchImpl(rpc.url, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
    });
    if (!response.ok) {
      return { ok: false, reason: 'The RPC did not answer. Check the URL and try again.' };
    }
    const payload = (await response.json()) as { result?: unknown; error?: { message?: string } };
    if (payload.error) {
      return { ok: false, reason: 'The RPC rejected the chain ID check. Check the URL and try again.' };
    }
    const chainId = parseRpcChainId(payload.result);
    if (chainId === null) {
      return { ok: false, reason: 'The RPC did not return a chain ID.' };
    }
    if (chainId !== expectedChainId) {
      return {
        ok: false,
        reason: `This RPC is chain ${chainId}, not ${expectedChainId}. Nothing was saved.`,
      };
    }
    return { ok: true, chainId };
  } catch {
    return { ok: false, reason: 'Could not reach that RPC. Check the URL and try again.' };
  }
}

export function addCustomNetwork(
  current: readonly CustomNetworkRecord[],
  record: CustomNetworkRecord,
): CustomNetworkRecord[] {
  const rest = current.filter((item) => item.id !== record.id);
  return normalizeCustomNetworks([...rest, record]);
}

export function removeCustomNetwork(current: readonly CustomNetworkRecord[], chainId: number): CustomNetworkRecord[] {
  return current.filter((item) => item.id !== chainId);
}

export function selectedChainOrDefault(chainId: number): ChainConfig {
  return tryGetChain(chainId) ?? getChain(1);
}
