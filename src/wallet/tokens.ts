import { getChain, isBuiltinChainId, type BuiltinChainId, type ChainId } from './chains';

export const NATIVE_TOKEN_ADDRESS = '0x0000000000000000000000000000000000000000';

export type TokenConfig = {
  chainId: ChainId;
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  native: boolean;
  custom?: boolean;
};

function native(chainId: ChainId): TokenConfig {
  const chain = getChain(chainId);
  return {
    chainId,
    address: NATIVE_TOKEN_ADDRESS,
    symbol: chain.symbol,
    name: chain.name,
    decimals: 18,
    native: true,
  };
}

function token(
  chainId: ChainId,
  address: string,
  symbol: string,
  name: string,
  decimals: number,
): TokenConfig {
  return { chainId, address, symbol, name, decimals, native: false };
}

export const TOKENS: Record<BuiltinChainId, TokenConfig[]> = {
  1: [
    native(1),
    token(1, '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', 'WETH', 'Wrapped Ether', 18),
    token(1, '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 'USDC', 'USD Coin', 6),
    token(1, '0xdAC17F958D2ee523a2206206994597C13D831ec7', 'USDT', 'Tether USD', 6),
    token(1, '0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84', 'stETH', 'Lido Staked ETH', 18),
    // ApeCoin: Yuga-protected (see yuga-allowlist.ts); decimals verified on-chain.
    token(1, '0x4d224452801ACEd8B2F0aebE155379bb5D594381', 'APE', 'ApeCoin', 18),
  ],
  8453: [
    native(8453),
    token(8453, '0x4200000000000000000000000000000000000006', 'WETH', 'Wrapped Ether', 18),
    token(8453, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 'USDC', 'USD Coin', 6),
    token(8453, '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', 'USDT', 'Tether USD', 6),
  ],
  42161: [
    native(42161),
    token(42161, '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', 'WETH', 'Wrapped Ether', 18),
    token(42161, '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', 'USDC', 'USD Coin', 6),
    token(42161, '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', 'USDT', 'Tether USD', 6),
    token(42161, '0x7f9FBf9bDd3F4105C478b996B648FE6e828a1e98', 'APE', 'ApeCoin', 18),
  ],
  10: [
    native(10),
    token(10, '0x4200000000000000000000000000000000000006', 'WETH', 'Wrapped Ether', 18),
    token(10, '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', 'USDC', 'USD Coin', 6),
    token(10, '0x94b008aA00579c1307B0EF2c499aD98a8ce58e58', 'USDT', 'Tether USD', 6),
  ],
  137: [
    native(137),
    token(137, '0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270', 'WPOL', 'Wrapped POL', 18),
    token(137, '0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619', 'WETH', 'Wrapped Ether', 18),
    token(137, '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', 'USDC', 'USD Coin', 6),
    token(137, '0xc2132D05D31c914a87C6611C10748AEb04B58e8F', 'USDT', 'Tether USD', 6),
  ],
  56: [
    native(56),
    token(56, '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', 'WBNB', 'Wrapped BNB', 18),
    token(56, '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', 'USDC', 'USD Coin', 18),
    token(56, '0x55d398326f99059fF775485246999027B3197955', 'USDT', 'Tether USD', 18),
    token(56, '0x8f86a15EC17cb3369d8b3E666dAdBC11daA82b79', 'APE', 'ApeCoin', 18),
  ],
  43114: [
    native(43114),
    token(43114, '0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7', 'WAVAX', 'Wrapped AVAX', 18),
    token(43114, '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', 'USDC', 'USD Coin', 6),
    token(43114, '0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7', 'USDT', 'Tether USD', 6),
  ],
  // ApeChain: name()/symbol()/decimals() read on-chain 2026-11-03. WAPE is named in docs.apechain.com;
  // WETH and USDT are the addresses in LI.FI's ApeChain token list. ApeUSD is ApeChain's native yield
  // stablecoin (not in LI.FI's list, so it cannot be swapped in-app). ApeETH is left out: no free price feed.
  33139: [
    native(33139),
    token(33139, '0x48b62137EdfA95a428D35C09E44256a739F6B557', 'WAPE', 'Wrapped ApeCoin', 18),
    token(33139, '0xA2235d059F80e176D931Ef76b6C51953Eb3fBEf4', 'ApeUSD', 'Ape USD', 18),
    token(33139, '0xf4D9235269a96aaDaFc9aDAe454a0618eBE37949', 'WETH', 'Wrapped Ether', 18),
    token(33139, '0x674843C06FF83502ddb4D37c2E09C01cdA38cbc8', 'USDT', 'Bridged stgUSDT', 6),
  ],
  // zkSync Era: WETH / USDC / USDT decimals checked with eth_call on 2026-12-24.
  324: [
    native(324),
    token(324, '0x5AEa5775959fBC2557Cc8789bC1bf90A239D9a91', 'WETH', 'Wrapped Ether', 18),
    token(324, '0x3355df6D4c9C3035724Fd0e3914dE96A5a83aaf4', 'USDC', 'USD Coin', 6),
    token(324, '0x493257fD37EDB34451f62EDf8D2a0C418852bA4C', 'USDT', 'Tether USD', 6),
  ],
  59144: [
    native(59144),
    token(59144, '0xe5D7C2a44FfDDf6b295A15c148167daaAf5Cf34f', 'WETH', 'Wrapped Ether', 18),
    token(59144, '0x176211869cA2b568f2A7D4EE941E073a821EE1ff', 'USDC', 'USD Coin', 6),
    token(59144, '0xA219439258ca9da29E9Cc4cE5596924745e12B93', 'USDT', 'Tether USD', 6),
  ],
  81457: [
    native(81457),
    token(81457, '0x4300000000000000000000000000000000000004', 'WETH', 'Wrapped Ether', 18),
    token(81457, '0x4300000000000000000000000000000000000003', 'USDB', 'USD Blast', 18),
  ],
  146: [
    native(146),
    token(146, '0x039e2fB66102314Ce7b64Ce5Ce3E5183bc94aD38', 'WS', 'Wrapped Sonic', 18),
    token(146, '0x29219dd400f2Bf60E5a23d13Be72B486D4038894', 'USDC', 'USD Coin', 6),
  ],
  534352: [
    native(534352),
    token(534352, '0x5300000000000000000000000000000000000004', 'WETH', 'Wrapped Ether', 18),
    token(534352, '0x06eFdBFf2a14a7c8E15944D1F4A48F9F95F663A4', 'USDC', 'USD Coin', 6),
    token(534352, '0xf55BEC9cafDbE8730f096Aa55dad6D22d44099Df', 'USDT', 'Tether USD', 6),
  ],
  25: [
    native(25),
    token(25, '0x5C7F8A570d578ED84E63fdFA7b1eE72dEae1AE23', 'WCRO', 'Wrapped CRO', 18),
    token(25, '0xc21223249CA28397B4B6541dfFaEcC539BfF0c59', 'USDC', 'USD Coin', 6),
    token(25, '0x66e428c3f67a68878562e79A0234c1F83c208770', 'USDT', 'Tether USD', 6),
  ],
};

let customTokens: TokenConfig[] = [];

export function replaceCustomTokens(tokens: readonly TokenConfig[]): void {
  customTokens = tokens.map((item) => ({ ...item, custom: true, native: false }));
}

export function isNativeTokenAddress(address: string): boolean {
  return address.toLowerCase() === NATIVE_TOKEN_ADDRESS;
}

export function builtinTokensForChain(chainId: ChainId): TokenConfig[] {
  if (isBuiltinChainId(chainId)) {
    return TOKENS[chainId];
  }
  return [];
}

export function tokensForChain(chainId: ChainId): TokenConfig[] {
  const builtin = builtinTokensForChain(chainId);
  const extras = customTokens.filter((item) => item.chainId === chainId);
  if (builtin.length > 0) {
    const seen = new Set(builtin.map((item) => item.address.toLowerCase()));
    return [...builtin, ...extras.filter((item) => !seen.has(item.address.toLowerCase()))];
  }
  return [native(chainId), ...extras];
}

export function findToken(chainId: ChainId, address: string): TokenConfig | undefined {
  const lower = address.toLowerCase();
  return tokensForChain(chainId).find((item) => item.address.toLowerCase() === lower);
}
