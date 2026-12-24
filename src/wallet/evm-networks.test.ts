import assert from 'node:assert/strict';
import test from 'node:test';

import { AbiCoder, Interface, parseEther } from 'ethers';

import {
  applyCustomNetworks,
  parseCustomChainId,
  validateCustomNetworkInput,
  validateCustomRpcUrl,
  verifyRpcChainId,
} from './custom-networks';
import {
  addCustomToken,
  readErc20Metadata,
  removeCustomToken,
} from './custom-tokens';
import { CHAINS, CHAIN_LIST, getChain, isChainId, listChains, parseChainId, replaceCustomChains } from './chains';
import { geckoIdForNative, geckoIdForToken } from './markets';
import { analyzeProtectedRequest } from './protected-guard';
import { assessShield } from './shield';
import { evmSwapPath, lifiSwapSupported, zeroExSupported } from './swap-config';
import { isWrapPair, WRAPPED_NATIVE } from './swap-guard';
import { replaceCustomTokens, tokensForChain } from './tokens';
import { addCustomAsset } from './vault-guard';
import { caipChainId, parseSwitchChainId, supportedCaipChains } from './wc';

const OWNER = '0x1111111111111111111111111111111111111111';
const FRIEND = '0x2222222222222222222222222222222222222222';
const CUSTOM_ID = 31337;
const TOKEN = '0x3333333333333333333333333333333333333333';
const SPENDER = '0x7f367cc41522ce07553e823bf3be79a889debe1b';

const NEW_CHAINS = [
  { id: 324, name: 'zkSync Era', symbol: 'ETH', rpc: 'https://mainnet.era.zksync.io' },
  { id: 59144, name: 'Linea', symbol: 'ETH', rpc: 'https://linea-rpc.publicnode.com' },
  { id: 81457, name: 'Blast', symbol: 'ETH', rpc: 'https://rpc.blast.io' },
  { id: 146, name: 'Sonic', symbol: 'S', rpc: 'https://rpc.soniclabs.com' },
  { id: 534352, name: 'Scroll', symbol: 'ETH', rpc: 'https://scroll-rpc.publicnode.com' },
  { id: 25, name: 'Cronos', symbol: 'CRO', rpc: 'https://cronos-evm-rpc.publicnode.com' },
] as const;

function resetRegistries() {
  replaceCustomChains([]);
  replaceCustomTokens([]);
}

function encodeString(value: string): string {
  return AbiCoder.defaultAbiCoder().encode(['string'], [value]);
}

function encodeDecimals(value: number): string {
  return AbiCoder.defaultAbiCoder().encode(['uint8'], [value]);
}

test('top EVM L2s and chains are built in with ids, symbols, explorers, and HTTPS RPCs', () => {
  resetRegistries();
  for (const expected of NEW_CHAINS) {
    assert.equal(isChainId(expected.id), true);
    assert.equal(parseChainId(String(expected.id)), expected.id);
    const chain = CHAINS[expected.id];
    assert.equal(chain.name, expected.name);
    assert.equal(chain.symbol, expected.symbol);
    assert.equal(chain.decimals, 18);
    assert.equal(chain.rpcUrl, expected.rpc);
    assert.ok(chain.rpcUrls.length >= 2, expected.name);
    assert.ok(chain.rpcUrls.every((url) => url.startsWith('https://')));
    assert.ok(chain.explorerTx.startsWith('https://'));
    assert.ok(CHAIN_LIST.some((item) => item.id === expected.id));
    const tokens = tokensForChain(expected.id);
    assert.equal(tokens[0]?.native, true);
    assert.equal(tokens[0]?.symbol, expected.symbol);
    assert.ok(tokens.some((item) => item.address.toLowerCase() === WRAPPED_NATIVE[expected.id].toLowerCase()));
    assert.equal(isWrapPair(expected.id, tokens[0]!, tokens.find((item) => item.symbol.startsWith('W'))!), true);
    assert.ok(geckoIdForNative(expected.id));
    for (const token of tokens) {
      assert.ok(geckoIdForToken(token), `${token.symbol} on ${expected.name}`);
    }
  }
  assert.equal(CHAIN_LIST.some((chain) => chain.name === 'ApeChain'), true);
  assert.equal(CHAIN_LIST.filter((chain) => /ape/i.test(chain.name)).length, 1);
});

test('WalletConnect eip155 namespaces include the new built-in chains', () => {
  resetRegistries();
  const chains = supportedCaipChains();
  for (const expected of NEW_CHAINS) {
    assert.ok(chains.includes(caipChainId(expected.id)), expected.name);
    assert.equal(parseSwitchChainId([{ chainId: `0x${expected.id.toString(16)}` }]), expected.id);
  }
});

test('swap routing: 0x on BoredSwap chains, LI.FI on supported L2s, fallback on Blast and custom networks', () => {
  resetRegistries();
  assert.equal(zeroExSupported(1), true);
  assert.equal(evmSwapPath(1), 'zerox');
  assert.equal(evmSwapPath(33139), 'lifi');
  assert.equal(lifiSwapSupported(324), true);
  assert.equal(evmSwapPath(324), 'lifi');
  assert.equal(evmSwapPath(59144), 'lifi');
  assert.equal(evmSwapPath(146), 'lifi');
  assert.equal(evmSwapPath(534352), 'lifi');
  assert.equal(evmSwapPath(25), 'lifi');
  assert.equal(evmSwapPath(81457), 'none');
  applyCustomNetworks([
    { id: CUSTOM_ID, name: 'Local Testnet', rpcUrl: 'https://rpc.example.com', symbol: 'TST', explorerUrl: '' },
  ]);
  assert.equal(evmSwapPath(CUSTOM_ID), 'none');
  resetRegistries();
});

test('custom RPC validation requires https, rejects localhost/private IPs, and blocks built-in chain ids', () => {
  assert.equal(validateCustomRpcUrl('http://rpc.example.com').ok, false);
  assert.equal(validateCustomRpcUrl('https://localhost:8545').ok, false);
  assert.equal(validateCustomRpcUrl('https://127.0.0.1').ok, false);
  assert.equal(validateCustomRpcUrl('https://192.168.1.10/rpc').ok, false);
  assert.equal(validateCustomRpcUrl('https://10.0.0.8').ok, false);
  assert.equal(validateCustomRpcUrl('https://172.16.0.4').ok, false);
  assert.equal(validateCustomRpcUrl('ftp://rpc.example.com').ok, false);
  assert.equal(validateCustomRpcUrl('https://rpc.example.com').ok, true);
  assert.equal(parseCustomChainId('31337'), 31337);
  assert.equal(parseCustomChainId('0x7a69'), 31337);
  assert.equal(parseCustomChainId('abc'), null);
  assert.equal(parseCustomChainId('0'), null);

  const builtin = validateCustomNetworkInput({
    name: 'Fake Eth',
    rpcUrl: 'https://rpc.example.com',
    chainId: 1,
    symbol: 'ETH',
  });
  assert.equal(builtin.ok, false);
  if (!builtin.ok) {
    assert.match(builtin.reason, /built-in/);
  }

  const ok = validateCustomNetworkInput({
    name: 'Example Chain',
    rpcUrl: 'https://rpc.example.com',
    chainId: '31337',
    symbol: 'exm',
    explorerUrl: 'https://explorer.example.com',
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.record.symbol, 'EXM');
    assert.equal(ok.record.id, 31337);
  }
});

test('custom network persistence registers the chain for balances, sends, and WalletConnect', () => {
  resetRegistries();
  applyCustomNetworks([
    {
      id: CUSTOM_ID,
      name: 'Example Chain',
      rpcUrl: 'https://rpc.example.com',
      symbol: 'EXM',
      explorerUrl: 'https://explorer.example.com',
    },
  ]);
  assert.equal(isChainId(CUSTOM_ID), true);
  assert.equal(getChain(CUSTOM_ID).name, 'Example Chain');
  assert.equal(getChain(CUSTOM_ID).custom, true);
  assert.equal(tokensForChain(CUSTOM_ID)[0]?.symbol, 'EXM');
  assert.ok(listChains().some((chain) => chain.id === CUSTOM_ID));
  assert.ok(supportedCaipChains().includes(`eip155:${CUSTOM_ID}`));
  assert.equal(parseSwitchChainId([{ chainId: '0x7a69' }]), CUSTOM_ID);
  resetRegistries();
  assert.equal(isChainId(CUSTOM_ID), false);
});

test('verifyRpcChainId accepts a matching eth_chainId and rejects a mismatch', async () => {
  const matching = await verifyRpcChainId('https://rpc.example.com', 31337, (async () => ({
    ok: true,
    json: async () => ({ result: '0x7a69' }),
  })) as unknown as typeof fetch);
  assert.equal(matching.ok, true);

  const mismatch = await verifyRpcChainId('https://rpc.example.com', 31337, (async () => ({
    ok: true,
    json: async () => ({ result: '0x1' }),
  })) as unknown as typeof fetch);
  assert.equal(mismatch.ok, false);
  if (!mismatch.ok) {
    assert.match(mismatch.reason, /chain 1, not 31337/);
  }

  const insecure = await verifyRpcChainId('http://rpc.example.com', 31337);
  assert.equal(insecure.ok, false);
});

test('custom ERC-20 import reads symbol/name/decimals, rejects duplicates, and can be removed', async () => {
  resetRegistries();
  const meta = await readErc20Metadata(TOKEN, async (_to, data) => {
    if (data === '0x95d89b41') return encodeString('EXM');
    if (data === '0x06fdde03') return encodeString('Example Token');
    if (data === '0x313ce567') return encodeDecimals(8);
    throw new Error('unexpected call');
  });
  assert.equal(meta.ok, true);
  if (!meta.ok) {
    return;
  }
  assert.equal(meta.symbol, 'EXM');
  assert.equal(meta.name, 'Example Token');
  assert.equal(meta.decimals, 8);

  const imported = addCustomToken([], {
    chainId: 1,
    address: TOKEN,
    symbol: meta.symbol,
    name: meta.name,
    decimals: meta.decimals,
  }, tokensForChain(1).map((item) => item.address));
  replaceCustomTokens(imported.map((item) => ({ ...item, native: false })));
  assert.ok(tokensForChain(1).some((item) => item.address.toLowerCase() === TOKEN));
  assert.throws(() => addCustomToken(imported, imported[0]!, tokensForChain(1).map((item) => item.address)));
  assert.throws(() =>
    addCustomToken([], {
      chainId: 1,
      address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      symbol: 'USDC',
      name: 'USD Coin',
      decimals: 6,
    }, tokensForChain(1).map((item) => item.address)),
  );
  const removed = removeCustomToken(imported, 1, TOKEN);
  replaceCustomTokens([]);
  assert.equal(removed.length, 0);
  assert.equal(tokensForChain(1).some((item) => item.address.toLowerCase() === TOKEN), false);

  const bad = await readErc20Metadata('not-an-address', async () => '0x');
  assert.equal(bad.ok, false);
  resetRegistries();
});

test('Drainer Shield v2 and Vault Guard stay active on a custom EVM network', () => {
  resetRegistries();
  applyCustomNetworks([
    { id: CUSTOM_ID, name: 'Example Chain', rpcUrl: 'https://rpc.example.com', symbol: 'EXM', explorerUrl: '' },
  ]);
  replaceCustomTokens([{ chainId: CUSTOM_ID, address: TOKEN, symbol: 'EXM', name: 'Example Token', decimals: 18, native: false }]);

  const iface = new Interface(['function approve(address,uint256)', 'function transfer(address,uint256)']);
  const unlimited = assessShield({
    owner: OWNER,
    effects: [],
    simulated: true,
    method: 'eth_sendTransaction',
    params: [{ from: OWNER, to: TOKEN, data: iface.encodeFunctionData('approve', [SPENDER, (1n << 256n) - 1n]) }],
    reputation: { [SPENDER]: { checked: true, hard: ['linked to stealing attacks'], soft: [] } },
  });
  assert.equal(unlimited.blocked, true);

  const customAssets = addCustomAsset([], {
    chainId: CUSTOM_ID,
    address: TOKEN,
    standard: 'ERC-20',
    name: 'Example Token',
    short: 'EXM',
  });
  const blocked = analyzeProtectedRequest({
    method: 'eth_sendTransaction',
    params: [{ from: OWNER, to: TOKEN, data: iface.encodeFunctionData('transfer', [FRIEND, parseEther('1')]) }],
    chainId: CUSTOM_ID,
    owner: OWNER,
    approvalsAllowed: () => false,
    floorWei: () => null,
    customAssets,
  });
  assert.equal(blocked.protected, true);
  assert.equal(blocked.blocked, true);

  const nativeSend = analyzeProtectedRequest({
    method: 'eth_sendTransaction',
    params: [{ from: OWNER, to: FRIEND, value: '0x1', data: '0x' }],
    chainId: CUSTOM_ID,
    owner: OWNER,
    approvalsAllowed: () => false,
    floorWei: () => null,
    customAssets: addCustomAsset([], {
      chainId: CUSTOM_ID,
      address: '0x0000000000000000000000000000000000000000',
      standard: 'ERC-20',
      name: 'Example Coin',
      short: 'EXM',
    }),
  });
  assert.equal(nativeSend.protected, true);
  resetRegistries();
});
