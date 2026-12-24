export type BuiltinChainId =
  | 1
  | 10
  | 25
  | 56
  | 137
  | 146
  | 324
  | 8453
  | 42161
  | 43114
  | 33139
  | 534352
  | 59144
  | 81457;

/** Any registered EVM chain id: a built-in network or a user-added custom network. */
export type ChainId = number;

export type ChainConfig = {
  id: ChainId;
  name: string;
  symbol: string;
  decimals: number;
  /** First public endpoint. Kept so existing callers can read a single URL. */
  rpcUrl: string;
  /** Ordered public endpoints. The first success wins; later URLs are fallbacks. */
  rpcUrls: string[];
  explorerTx: string;
  explorerAddress: string;
  activityUrl: string;
  nftApi?: string;
  /** True for a user-added network stored on this device. */
  custom?: boolean;
};

/** Public JSON-RPC list. An env override is tried first, then these defaults. */
function rpcEndpoints(envValue: string | undefined, defaults: readonly string[]): string[] {
  const override = envValue?.trim();
  const urls = override ? [override, ...defaults] : [...defaults];
  return [...new Set(urls.filter(Boolean))];
}

function chainRpc(envValue: string | undefined, defaults: readonly string[]): { rpcUrl: string; rpcUrls: string[] } {
  const rpcUrls = rpcEndpoints(envValue, defaults);
  const rpcUrl = rpcUrls[0];
  if (!rpcUrl) {
    throw new Error('Each chain needs at least one RPC URL');
  }
  return { rpcUrl, rpcUrls };
}

// Verified with curl eth_blockNumber on 2026-10-31. Dead hosts are omitted:
// eth.llamarpc.com, polygon-rpc.com, polygon.llamarpc.com, base.llamarpc.com.
const publicRpc = {
  ethereum: chainRpc(process.env.EXPO_PUBLIC_ETH_RPC, [
    'https://ethereum-rpc.publicnode.com',
    'https://eth.drpc.org',
    'https://rpc.mevblocker.io',
    'https://gateway.tenderly.co/public/mainnet',
  ]),
  optimism: chainRpc(process.env.EXPO_PUBLIC_OP_RPC, [
    'https://optimism-rpc.publicnode.com',
    'https://mainnet.optimism.io',
    'https://gateway.tenderly.co/public/optimism',
  ]),
  bnb: chainRpc(process.env.EXPO_PUBLIC_BNB_RPC, [
    'https://bsc-rpc.publicnode.com',
    'https://bsc-dataseed.binance.org',
    'https://bsc-dataseed1.binance.org',
  ]),
  polygon: chainRpc(process.env.EXPO_PUBLIC_POLYGON_RPC, [
    'https://polygon-bor-rpc.publicnode.com',
    'https://polygon.drpc.org',
    'https://gateway.tenderly.co/public/polygon',
  ]),
  base: chainRpc(process.env.EXPO_PUBLIC_BASE_RPC, [
    'https://mainnet.base.org',
    'https://base.drpc.org',
    'https://base-rpc.publicnode.com',
  ]),
  arbitrum: chainRpc(process.env.EXPO_PUBLIC_ARB_RPC, [
    'https://arbitrum-one-rpc.publicnode.com',
    'https://arb1.arbitrum.io/rpc',
    'https://arbitrum.drpc.org',
  ]),
  avalanche: chainRpc(process.env.EXPO_PUBLIC_AVAX_RPC, [
    'https://avalanche-c-chain-rpc.publicnode.com',
    'https://api.avax.network/ext/bc/C/rpc',
    'https://avalanche.drpc.org',
  ]),
  // ApeChain (chain id 33139 / 0x8173, gas token APE). rpc.apechain.com is the official RPC in
  // docs.apechain.com; the Caldera, dRPC and thirdweb hosts are fallbacks. All four answered
  // eth_chainId 0x8173 on 2026-11-03. publicnode has no ApeChain endpoint (404).
  apechain: chainRpc(process.env.EXPO_PUBLIC_APECHAIN_RPC, [
    'https://rpc.apechain.com',
    'https://apechain.calderachain.xyz/http',
    'https://apechain.drpc.org',
    'https://33139.rpc.thirdweb.com',
  ]),
  // Top EVM L2s / chains added 2026-12-24. Each first URL answered eth_chainId for that network.
  zksync: chainRpc(process.env.EXPO_PUBLIC_ZKSYNC_RPC, [
    'https://mainnet.era.zksync.io',
    'https://zksync.drpc.org',
    'https://1rpc.io/zksync2-era',
  ]),
  linea: chainRpc(process.env.EXPO_PUBLIC_LINEA_RPC, [
    'https://linea-rpc.publicnode.com',
    'https://rpc.linea.build',
    'https://linea.drpc.org',
    'https://1rpc.io/linea',
  ]),
  blast: chainRpc(process.env.EXPO_PUBLIC_BLAST_RPC, [
    'https://rpc.blast.io',
    'https://blast-rpc.publicnode.com',
    'https://blast.din.dev/rpc',
  ]),
  sonic: chainRpc(process.env.EXPO_PUBLIC_SONIC_RPC, [
    'https://rpc.soniclabs.com',
    'https://sonic-rpc.publicnode.com',
    'https://sonic.drpc.org',
  ]),
  scroll: chainRpc(process.env.EXPO_PUBLIC_SCROLL_RPC, [
    'https://scroll-rpc.publicnode.com',
    'https://rpc.scroll.io',
    'https://scroll.drpc.org',
    'https://1rpc.io/scroll',
  ]),
  cronos: chainRpc(process.env.EXPO_PUBLIC_CRONOS_RPC, [
    'https://cronos-evm-rpc.publicnode.com',
    'https://evm.cronos.org',
    'https://cronos.drpc.org',
    'https://1rpc.io/cro',
  ]),
};

export const CHAINS: Record<BuiltinChainId, ChainConfig> = {
  1: {
    id: 1,
    name: 'Ethereum',
    symbol: 'ETH',
    decimals: 18,
    ...publicRpc.ethereum,
    explorerTx: 'https://etherscan.io/tx/',
    explorerAddress: 'https://etherscan.io/address/',
    activityUrl: 'https://eth.blockscout.com/api',
    nftApi: 'https://eth.blockscout.com/api/v2',
  },
  10: {
    id: 10,
    name: 'Optimism',
    symbol: 'ETH',
    decimals: 18,
    ...publicRpc.optimism,
    explorerTx: 'https://optimistic.etherscan.io/tx/',
    explorerAddress: 'https://optimistic.etherscan.io/address/',
    activityUrl: 'https://explorer.optimism.io/api',
    nftApi: 'https://explorer.optimism.io/api/v2',
  },
  56: {
    id: 56,
    name: 'BNB Chain',
    symbol: 'BNB',
    decimals: 18,
    ...publicRpc.bnb,
    explorerTx: 'https://bscscan.com/tx/',
    explorerAddress: 'https://bscscan.com/address/',
    activityUrl: 'https://bsc.blockscout.com/api',
  },
  137: {
    id: 137,
    name: 'Polygon',
    symbol: 'POL',
    decimals: 18,
    ...publicRpc.polygon,
    explorerTx: 'https://polygonscan.com/tx/',
    explorerAddress: 'https://polygonscan.com/address/',
    activityUrl: 'https://polygon.blockscout.com/api',
    nftApi: 'https://polygon.blockscout.com/api/v2',
  },
  8453: {
    id: 8453,
    name: 'Base',
    symbol: 'ETH',
    decimals: 18,
    ...publicRpc.base,
    explorerTx: 'https://basescan.org/tx/',
    explorerAddress: 'https://basescan.org/address/',
    activityUrl: 'https://base.blockscout.com/api',
    nftApi: 'https://base.blockscout.com/api/v2',
  },
  42161: {
    id: 42161,
    name: 'Arbitrum',
    symbol: 'ETH',
    decimals: 18,
    ...publicRpc.arbitrum,
    explorerTx: 'https://arbiscan.io/tx/',
    explorerAddress: 'https://arbiscan.io/address/',
    activityUrl: 'https://arbitrum.blockscout.com/api',
    nftApi: 'https://arbitrum.blockscout.com/api/v2',
  },
  43114: {
    id: 43114,
    name: 'Avalanche',
    symbol: 'AVAX',
    decimals: 18,
    ...publicRpc.avalanche,
    explorerTx: 'https://snowscan.xyz/tx/',
    explorerAddress: 'https://snowscan.xyz/address/',
    activityUrl:
      'https://api.routescan.io/v2/network/mainnet/evm/43114/etherscan/api',
  },
  33139: {
    id: 33139,
    name: 'ApeChain',
    symbol: 'APE',
    decimals: 18,
    ...publicRpc.apechain,
    explorerTx: 'https://apescan.io/tx/',
    explorerAddress: 'https://apescan.io/address/',
    // ApeScan's own /api needs a key for txlist; the Caldera Blockscout explorer is keyless.
    activityUrl: 'https://apechain.calderaexplorer.xyz/api',
    nftApi: 'https://apechain.calderaexplorer.xyz/api/v2',
  },
  324: {
    id: 324,
    name: 'zkSync Era',
    symbol: 'ETH',
    decimals: 18,
    ...publicRpc.zksync,
    explorerTx: 'https://explorer.zksync.io/tx/',
    explorerAddress: 'https://explorer.zksync.io/address/',
    activityUrl: 'https://zksync.blockscout.com/api',
    nftApi: 'https://zksync.blockscout.com/api/v2',
  },
  59144: {
    id: 59144,
    name: 'Linea',
    symbol: 'ETH',
    decimals: 18,
    ...publicRpc.linea,
    explorerTx: 'https://lineascan.build/tx/',
    explorerAddress: 'https://lineascan.build/address/',
    activityUrl: 'https://explorer.linea.build/api',
    nftApi: 'https://explorer.linea.build/api/v2',
  },
  81457: {
    id: 81457,
    name: 'Blast',
    symbol: 'ETH',
    decimals: 18,
    ...publicRpc.blast,
    explorerTx: 'https://blastscan.io/tx/',
    explorerAddress: 'https://blastscan.io/address/',
    activityUrl: 'https://blast.blockscout.com/api',
  },
  146: {
    id: 146,
    name: 'Sonic',
    symbol: 'S',
    decimals: 18,
    ...publicRpc.sonic,
    explorerTx: 'https://sonicscan.org/tx/',
    explorerAddress: 'https://sonicscan.org/address/',
    activityUrl: 'https://sonicscan.org/api',
  },
  534352: {
    id: 534352,
    name: 'Scroll',
    symbol: 'ETH',
    decimals: 18,
    ...publicRpc.scroll,
    explorerTx: 'https://scrollscan.com/tx/',
    explorerAddress: 'https://scrollscan.com/address/',
    activityUrl: 'https://scroll.blockscout.com/api',
    nftApi: 'https://scroll.blockscout.com/api/v2',
  },
  25: {
    id: 25,
    name: 'Cronos',
    symbol: 'CRO',
    decimals: 18,
    ...publicRpc.cronos,
    explorerTx: 'https://cronoscan.com/tx/',
    explorerAddress: 'https://cronoscan.com/address/',
    activityUrl: 'https://cronos.org/explorer/api',
  },
};

export const CHAIN_LIST: ChainConfig[] = [
  CHAINS[1],
  CHAINS[8453],
  CHAINS[42161],
  CHAINS[10],
  CHAINS[137],
  CHAINS[56],
  CHAINS[43114],
  CHAINS[33139],
  CHAINS[324],
  CHAINS[59144],
  CHAINS[81457],
  CHAINS[146],
  CHAINS[534352],
  CHAINS[25],
];

export const DEFAULT_CHAIN_ID: ChainId = 1;

const BUILTIN_CHAIN_IDS = new Set<number>(CHAIN_LIST.map((chain) => chain.id));

let customChains: ChainConfig[] = [];

export function isBuiltinChainId(value: number): value is BuiltinChainId {
  return BUILTIN_CHAIN_IDS.has(value);
}

export function replaceCustomChains(chains: readonly ChainConfig[]): void {
  customChains = chains.map((chain) => ({ ...chain, custom: true, rpcUrls: [...chain.rpcUrls] }));
}

export function customChainList(): ChainConfig[] {
  return customChains.map((chain) => ({ ...chain, rpcUrls: [...chain.rpcUrls] }));
}

/** Built-in networks first, then user-added custom networks. */
export function listChains(): ChainConfig[] {
  return [...CHAIN_LIST, ...customChains];
}

export function isChainId(value: number): value is ChainId {
  return isBuiltinChainId(value) || customChains.some((chain) => chain.id === value);
}

export function parseChainId(value: string | number): ChainId | null {
  const numeric = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(numeric)) {
    return null;
  }
  return isChainId(numeric) ? numeric : null;
}

export function tryGetChain(chainId: number): ChainConfig | null {
  if (isBuiltinChainId(chainId)) {
    return CHAINS[chainId];
  }
  return customChains.find((chain) => chain.id === chainId) ?? null;
}

export function getChain(chainId: number): ChainConfig {
  const chain = tryGetChain(chainId);
  if (!chain) {
    throw new Error(`Unsupported network ${chainId}.`);
  }
  return chain;
}

export function chainName(chainId: number): string {
  return tryGetChain(chainId)?.name ?? `chain ${chainId}`;
}

export function chainSymbol(chainId: number): string {
  return tryGetChain(chainId)?.symbol ?? 'ETH';
}
