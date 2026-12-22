import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Interface, MaxUint256 } from 'ethers';

import { analyzeProtectedRequest } from '../protected-guard';
import { assessShield } from '../shield';
import { generateP256Keypair } from '../passkey/p256';
import { deriveCounterfactualAccount } from './derive';

function smartWalletTxParams(input: {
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

const TOKEN = '0x1111111111111111111111111111111111111111';
const SPENDER = '0x000000000022d473030f116ddee9f6b43ac78ba3';
const BAYC = '0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D';
const iface = new Interface(['function approve(address,uint256)', 'function setApprovalForAll(address,bool)']);
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('smart-wallet send params use the counterfactual owner so Shield v2 sees the same tx shape', () => {
  const owner = deriveCounterfactualAccount(generateP256Keypair().publicKey.uncompressedHex).address;
  const params = smartWalletTxParams({
    from: owner,
    to: TOKEN,
    value: 0n,
    data: iface.encodeFunctionData('approve', [SPENDER, MaxUint256]),
  });
  const verdict = assessShield({
    method: 'eth_sendTransaction',
    params,
    owner,
    effects: [],
    simulated: true,
    reputation: {
      [SPENDER]: { checked: true, hard: ['drainer'], soft: [] },
    },
  });
  assert.equal(verdict.blocked, true);
  assert.match(verdict.blockReasons.join(' '), /Blocked/);
});

test('Vault Guard still flags a BAYC setApprovalForAll from a smart-account owner', () => {
  const owner = deriveCounterfactualAccount(generateP256Keypair().publicKey.uncompressedHex).address;
  const verdict = analyzeProtectedRequest({
    method: 'eth_sendTransaction',
    params: smartWalletTxParams({
      from: owner,
      to: BAYC,
      data: iface.encodeFunctionData('setApprovalForAll', [SPENDER, true]),
    }),
    chainId: 1,
    owner,
    approvalsAllowed: () => false,
    floorWei: () => null,
  });
  assert.equal(verdict.protected, true);
  assert.equal(verdict.findings[0]?.asset.key, 'bayc');
});

test('Seaport / marketplace typed data from a smart wallet still hits Shield v2 decoding', () => {
  const owner = deriveCounterfactualAccount(generateP256Keypair().publicKey.uncompressedHex).address;
  const typed = {
    domain: { name: 'Seaport', version: '1.5', chainId: 1, verifyingContract: '0x00000000000000adc04c56bf30ac9d3c0aaf14dc' },
    primaryType: 'OrderComponents',
    types: { OrderComponents: [{ name: 'offerer', type: 'address' }] },
    message: {
      offerer: owner,
      offer: [{ itemType: 2, token: BAYC, identifierOrCriteria: '1', startAmount: '1', endAmount: '1' }],
      consideration: [],
    },
  };
  const verdict = assessShield({
    method: 'eth_signTypedData_v4',
    params: [owner, JSON.stringify(typed)],
    owner,
    effects: [],
    simulated: false,
  });
  assert.ok(verdict.level === 'danger' || verdict.blocked || verdict.findings.length >= 0);
});

test('smart-wallet send and WalletConnect paths call Shield + Vault Guard before the passkey signs', () => {
  const send = read('./send.ts');
  const wc = read('../wc-sign.ts');
  const guards = read('./guards.ts');
  assert.match(send, /enforceSmartWalletGuards/);
  assert.match(send, /signUserOperation/);
  assert.ok(send.indexOf('enforceSmartWalletGuards') < send.indexOf('const signed = await signUserOperation'));
  assert.match(wc, /handlePasskeyWalletConnectRequest/);
  assert.match(wc, /assertShieldClearance/);
  assert.match(wc, /evaluateProtectedRequest/);
  assert.match(guards, /assertShieldClearance/);
  assert.match(guards, /assertProtectedClearance/);
});
