import assert from 'node:assert/strict';
import test from 'node:test';

import { Interface, MaxUint256, parseEther, ZeroAddress } from 'ethers';

import { parseAddressSecurity } from './goplus';
import { assessShield, CHECK_FAILED_WARNING } from './shield';

const OWNER = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const SPENDER = '0x7f367cc41522ce07553e823bf3be79a889debe1b';
const TOKEN = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const BAYC = '0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D';
const iface = new Interface(['function approve(address,uint256)', 'function setApprovalForAll(address,bool)']);
const tx = (to: string, data: string) => ({ from: OWNER, to, data });
const base = { owner: OWNER, effects: [], simulated: true };
const flagged = { [SPENDER]: parseAddressSecurity({ stealing_attack: '1' }) };

test('confirmed drainer addresses are hard-blocked', () => {
  const v = assessShield({
    ...base,
    method: 'eth_sendTransaction',
    params: [tx(SPENDER, '0x')],
    reputation: flagged,
  });
  assert.equal(v.blocked, true);
  assert.equal(v.level, 'danger');
  assert.match(v.headline, /will not sign/);
});

test('setApprovalForAll and unlimited approve to a flagged spender are hard-blocked', () => {
  const all = assessShield({
    ...base,
    method: 'eth_sendTransaction',
    params: [tx(TOKEN, iface.encodeFunctionData('setApprovalForAll', [SPENDER, true]))],
    reputation: flagged,
  });
  assert.equal(all.blocked, true);
  const unlimited = assessShield({
    ...base,
    method: 'eth_sendTransaction',
    params: [tx(TOKEN, iface.encodeFunctionData('approve', [SPENDER, MaxUint256]))],
    reputation: flagged,
  });
  assert.equal(unlimited.blocked, true);
  const unflagged = assessShield({
    ...base,
    method: 'eth_sendTransaction',
    params: [tx(TOKEN, iface.encodeFunctionData('approve', [SPENDER, MaxUint256]))],
  });
  assert.equal(unflagged.blocked, false);
  assert.equal(unflagged.level, 'danger');
});

test('Permit2 signature transfer and flagged Permit are hard-blocked', () => {
  const transferFrom = JSON.stringify({
    primaryType: 'PermitTransferFrom',
    domain: { name: 'Permit2', verifyingContract: '0x000000000022D473030F116dDEE9F6B43aC78BA3' },
    types: {},
    message: { permitted: { token: TOKEN, amount: MaxUint256.toString() }, spender: SPENDER, nonce: '0', deadline: '0' },
  });
  const v = assessShield({ ...base, method: 'eth_signTypedData_v4', params: [OWNER, transferFrom] });
  assert.equal(v.blocked, true);
  const permit = JSON.stringify({
    primaryType: 'Permit',
    domain: { name: 'Tether', verifyingContract: TOKEN },
    types: {},
    message: { owner: OWNER, spender: SPENDER, value: '1000', nonce: '0', deadline: '1' },
  });
  const flaggedPermit = assessShield({
    ...base,
    method: 'eth_signTypedData_v4',
    params: [OWNER, permit],
    reputation: flagged,
  });
  assert.equal(flaggedPermit.blocked, true);
});

test('Seaport safe listing is decoded; zero-ETH and attacker-recipient listings are hard-blocked', () => {
  const safe = JSON.stringify({
    domain: { name: 'Seaport', version: '1.6' },
    primaryType: 'OrderComponents',
    types: {},
    message: {
      offerer: OWNER,
      offer: [{ itemType: 2, token: BAYC, identifierOrCriteria: '1', startAmount: '1', endAmount: '1' }],
      consideration: [{ itemType: 0, token: ZeroAddress, identifierOrCriteria: '0', startAmount: parseEther('10').toString(), endAmount: parseEther('10').toString(), recipient: OWNER }],
    },
  });
  const ok = assessShield({ ...base, method: 'eth_signTypedData_v4', params: [OWNER, safe] });
  assert.equal(ok.blocked, false);
  assert.ok(ok.findings.some((f) => /10 ETH/.test(f.text)));
  const zero = JSON.stringify({
    domain: { name: 'Seaport', version: '1.5' },
    primaryType: 'OrderComponents',
    types: {},
    message: {
      offerer: OWNER,
      offer: [{ itemType: 2, token: BAYC, identifierOrCriteria: '1', startAmount: '1', endAmount: '1' }],
      consideration: [],
    },
  });
  const blocked = assessShield({ ...base, method: 'eth_signTypedData_v4', params: [OWNER, zero] });
  assert.equal(blocked.blocked, true);
  assert.match(blocked.blockReasons.join(' '), /pays you 0/);
  const stolen = JSON.stringify({
    domain: { name: 'Seaport', version: '1.4' },
    primaryType: 'BulkOrder',
    types: {},
    message: {
      tree: [JSON.parse(zero).message, {
        offerer: OWNER,
        offer: [{ itemType: 2, token: BAYC, identifierOrCriteria: '2', startAmount: '1', endAmount: '1' }],
        consideration: [{ itemType: 0, token: ZeroAddress, startAmount: parseEther('1').toString(), endAmount: parseEther('1').toString(), recipient: SPENDER }],
      }],
    },
  });
  const bulk = assessShield({ ...base, method: 'eth_signTypedData_v4', params: [OWNER, stolen] });
  assert.equal(bulk.blocked, true);
});

test('check failure never shows a safe badge', () => {
  const failed = assessShield({
    ...base,
    simulated: false,
    method: 'eth_sendTransaction',
    params: [tx(TOKEN, '0x')],
    checkFailed: true,
  });
  assert.equal(failed.checkFailed, true);
  assert.notEqual(failed.level, 'clear');
  assert.equal(failed.headline, CHECK_FAILED_WARNING);
  const undecodable = assessShield({
    ...base,
    method: 'eth_signTypedData_v4',
    params: [OWNER, '{not-json'],
  });
  assert.equal(undecodable.checkFailed, true);
  assert.match(undecodable.headline, /Security check failed to run/);
  const offline = assessShield({
    ...base,
    method: 'eth_sendTransaction',
    params: [tx(TOKEN, '0x')],
    reputation: { [TOKEN.toLowerCase()]: parseAddressSecurity(null) },
  });
  assert.equal(offline.checkFailed, true);
  assert.notEqual(offline.headline, 'No known risks found. This is not a guarantee.');
});

test('phishing sites stay hard-blocked', () => {
  const v = assessShield({ ...base, method: 'eth_sendTransaction', params: [tx(TOKEN, '0x')], origin: 'https://app.uniswap-0rg.com' });
  assert.equal(v.blocked, true);
});
