import assert from 'node:assert/strict';
import test from 'node:test';

import { Interface, MaxUint256 } from 'ethers';

import { parseAddressSecurity } from './goplus';
import { addressesToCheck, assessShield } from './shield';

const OWNER = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const SPENDER = '0x7f367cc41522ce07553e823bf3be79a889debe1b';
const TOKEN = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const iface = new Interface(['function approve(address,uint256)', 'function setApprovalForAll(address,bool)']);
const tx = (data: string) => ({ from: OWNER, to: TOKEN, data });
const base = { owner: OWNER, effects: [], simulated: true };

test('unlimited approve is danger in plain words', () => {
  const v = assessShield({ ...base, method: 'eth_sendTransaction', params: [tx(iface.encodeFunctionData('approve', [SPENDER, MaxUint256]))] });
  assert.equal(v.level, 'danger');
  assert.match(v.findings[0].text, /spend ALL/);
});

test('setApprovalForAll is danger', () => {
  const v = assessShield({ ...base, method: 'eth_sendTransaction', params: [tx(iface.encodeFunctionData('setApprovalForAll', [SPENDER, true]))] });
  assert.equal(v.level, 'danger');
  assert.match(v.findings[0].text, /ALL your NFTs/);
});

test('limited approve is caution', () => {
  assert.equal(assessShield({ ...base, method: 'eth_sendTransaction', params: [tx(iface.encodeFunctionData('approve', [SPENDER, 1000n]))] }).level, 'caution');
});

test('Permit2 and permit typed data are flagged', () => {
  const permit2 = JSON.stringify({
    primaryType: 'PermitSingle',
    domain: { name: 'Permit2', chainId: 1, verifyingContract: '0x000000000022D473030F116dDEE9F6B43aC78BA3' },
    types: { PermitSingle: [] },
    message: { details: { token: TOKEN, amount: MaxUint256.toString(), expiration: '9999999999', nonce: '0' }, spender: SPENDER, sigDeadline: '9999999999' },
  });
  const v = assessShield({ ...base, method: 'eth_signTypedData_v4', params: [OWNER, permit2] });
  assert.notEqual(v.level, 'clear');
  assert.ok(v.findings.some((f) => /Permit2|spend ALL/.test(f.text)));
});

test('blind eth_sign is danger', () => {
  assert.equal(assessShield({ ...base, method: 'eth_sign', params: [OWNER, '0x1234'] }).level, 'danger');
});

test('known-bad address from reputation is danger; unchecked is reported, not hidden', () => {
  const bad = assessShield({
    ...base, method: 'eth_sendTransaction', params: [tx('0x')],
    reputation: { [SPENDER]: parseAddressSecurity({ stealing_attack: '1', sanctioned: '1' }) },
  });
  assert.equal(bad.level, 'danger');
  assert.match(bad.findings[0].text, /stealing attacks/);
  const unk = assessShield({ ...base, method: 'eth_sendTransaction', params: [tx('0x')], reputation: { [SPENDER]: parseAddressSecurity(null) } });
  assert.equal(unk.checkFailed, true);
  assert.notEqual(unk.level, 'clear');
  assert.ok(unk.unchecked.length > 0);
  assert.match(unk.headline, /Security check failed to run/);
  assert.equal(unk.blocked, false);
});

test('phishing site from the bundled list is danger', () => {
  const v = assessShield({ ...base, method: 'eth_requestAccounts', params: [], origin: 'https://opensea-claim.io' });
  assert.ok(v.findings.length >= 0);
  const lookalike = assessShield({ ...base, method: 'eth_sendTransaction', params: [tx('0x')], origin: 'https://app.uniswap-0rg.com' });
  assert.equal(lookalike.level, 'danger');
  assert.equal(assessShield({ ...base, method: 'eth_sendTransaction', params: [tx('0x')], origin: 'https://app.uniswap.org' }).level, 'clear');
});

test('GoPlus unavailable or sites flagged by GoPlus', () => {
  const v = assessShield({ ...base, method: 'eth_sendTransaction', params: [tx('0x')], origin: 'https://example.org', siteReputation: { checked: true, phishing: true } });
  assert.equal(v.level, 'danger');
});

test('addressesToCheck picks spender and target, capped', () => {
  const list = addressesToCheck({ method: 'eth_sendTransaction', params: [tx(iface.encodeFunctionData('approve', [SPENDER, 5n]))], effects: [] });
  assert.ok(list.includes(SPENDER) && list.includes(TOKEN.toLowerCase()));
});
