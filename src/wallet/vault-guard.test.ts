import assert from 'node:assert/strict';
import test from 'node:test';

import { Interface, parseEther } from 'ethers';

import { analyzeProtectedRequest, type GuardInput } from './protected-guard';
import {
  APPROVAL_WINDOW_MS,
  approvalsAllowed,
  DEFAULT_PROTECTED_POLICY,
  normalizePolicy,
  openApprovalWindow,
  pruneExpiredWindows,
} from './protected-policy';
import {
  addCustomAsset,
  customAssetKey,
  guardedAssetFor,
  removeCustomAsset,
} from './vault-guard';

const OWNER = '0x1111111111111111111111111111111111111111';
const SCAMMER = '0x2222222222222222222222222222222222222222';
const AZUKI = '0xED5AF388653567Af2F388E6224dC7C4b3241C544';
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const BAYC = '0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D';

const IFACE = new Interface([
  'function setApprovalForAll(address operator, bool approved)',
  'function transferFrom(address from, address to, uint256 id)',
  'function approve(address spender, uint256 amount)',
  'function transfer(address to, uint256 amount)',
]);

function customPolicy() {
  let assets = addCustomAsset([], { chainId: 1, address: AZUKI, standard: 'ERC-721', name: 'Azuki', short: 'AZUKI' });
  assets = addCustomAsset(assets, { chainId: 1, address: USDC, standard: 'ERC-20', name: 'USD Coin', short: 'USDC', threshold: '1000000' });
  return { ...DEFAULT_PROTECTED_POLICY, customAssets: assets };
}

function input(method: string, params: unknown[], extra: Partial<GuardInput> = {}): GuardInput {
  const policy = customPolicy();
  return {
    method,
    params,
    chainId: 1,
    owner: OWNER,
    approvalsAllowed: () => false,
    floorWei: () => parseEther('10'),
    customAssets: policy.customAssets,
    ...extra,
  };
}

test('custom collections and tokens persist through policy normalize', () => {
  const policy = customPolicy();
  const roundTrip = normalizePolicy(JSON.parse(JSON.stringify(policy)));
  assert.equal(roundTrip.customAssets.length, 2);
  assert.equal(roundTrip.customAssets[0]?.address, AZUKI);
  assert.equal(roundTrip.customAssets[1]?.threshold, '1000000');
  const removed = { ...roundTrip, customAssets: removeCustomAsset(roundTrip.customAssets, customAssetKey(1, AZUKI)) };
  assert.equal(normalizePolicy(removed).customAssets.length, 1);
});

test('built-in BAYC stays protected and is not stored as a custom asset', () => {
  assert.equal(guardedAssetFor(1, BAYC, customPolicy().customAssets)?.key, 'bayc');
  assert.throws(() => addCustomAsset([], { chainId: 1, address: BAYC, standard: 'ERC-721', name: 'Fake BAYC' }));
});

test('custom NFT approvals, transfers, and Seaport listings hard-block until the timed unlock', () => {
  const approve = analyzeProtectedRequest(input('eth_sendTransaction', [{ from: OWNER, to: AZUKI, data: IFACE.encodeFunctionData('setApprovalForAll', [SCAMMER, true]) }]));
  assert.equal(approve.protected, true);
  assert.equal(approve.blocked, true);
  assert.match(approve.blockReasons[0] ?? '', /Vault Guard/);
  const send = analyzeProtectedRequest(input('eth_sendTransaction', [{ from: OWNER, to: AZUKI, data: IFACE.encodeFunctionData('transferFrom', [OWNER, SCAMMER, 7n]) }]));
  assert.equal(send.blocked, true);
  const listing = JSON.stringify({
    domain: { name: 'Seaport', version: '1.6' },
    primaryType: 'OrderComponents',
    types: {},
    message: {
      offerer: OWNER,
      offer: [{ itemType: 2, token: AZUKI, identifierOrCriteria: '7', startAmount: '1', endAmount: '1' }],
      consideration: [{ itemType: 0, token: '0x0000000000000000000000000000000000000000', startAmount: parseEther('2').toString(), endAmount: parseEther('2').toString(), recipient: OWNER }],
    },
  });
  const listed = analyzeProtectedRequest(input('eth_signTypedData_v4', [OWNER, listing]));
  assert.equal(listed.protected, true);
  assert.equal(listed.blocked, true);
  const unlocked = analyzeProtectedRequest({
    ...input('eth_sendTransaction', [{ from: OWNER, to: AZUKI, data: IFACE.encodeFunctionData('transferFrom', [OWNER, SCAMMER, 7n]) }]),
    approvalsAllowed: (key) => key === customAssetKey(1, AZUKI),
  });
  assert.equal(unlocked.blocked, false);
  assert.equal(unlocked.protected, true);
});

test('custom token threshold skips small transfers and locks large ones', () => {
  const small = analyzeProtectedRequest(input('eth_sendTransaction', [{ from: OWNER, to: USDC, data: IFACE.encodeFunctionData('transfer', [SCAMMER, 10n]) }]));
  assert.equal(small.protected, false);
  const large = analyzeProtectedRequest(input('eth_sendTransaction', [{ from: OWNER, to: USDC, data: IFACE.encodeFunctionData('transfer', [SCAMMER, 2_000_000n]) }]));
  assert.equal(large.protected, true);
  assert.equal(large.blocked, true);
});

test('timed unlock window still expires after 10 minutes for custom keys', () => {
  const now = 5_000_000;
  const key = customAssetKey(1, AZUKI);
  const open = openApprovalWindow(customPolicy(), key, now);
  assert.equal(approvalsAllowed(open, key, now + 1000), true);
  assert.equal(approvalsAllowed(open, key, now + APPROVAL_WINDOW_MS + 1), false);
  assert.deepEqual(pruneExpiredWindows(open, now + APPROVAL_WINDOW_MS + 1).approvalWindows, {});
});

test('unrelated contracts stay unguarded', () => {
  const other = analyzeProtectedRequest(input('eth_sendTransaction', [{ from: OWNER, to: '0x3333333333333333333333333333333333333333', data: IFACE.encodeFunctionData('setApprovalForAll', [SCAMMER, true]) }]));
  assert.equal(other.protected, false);
});
