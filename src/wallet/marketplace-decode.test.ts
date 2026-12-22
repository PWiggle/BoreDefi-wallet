import assert from 'node:assert/strict';
import test from 'node:test';

import { parseEther, ZeroAddress } from 'ethers';

import { decodeMarketplacePayload } from './marketplace-decode';

const OWNER = '0x1111111111111111111111111111111111111111';
const SCAMMER = '0x2222222222222222222222222222222222222222';
const BAYC = '0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D';
const WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';

function seaport(consideration: unknown[], version = '1.6') {
  return {
    domain: { name: 'Seaport', version, chainId: 1, verifyingContract: '0x0000000000000068F116a894984e2DB1123eB395' },
    primaryType: 'OrderComponents',
    types: {},
    message: {
      offerer: OWNER,
      offer: [{ itemType: 2, token: BAYC, identifierOrCriteria: '5', startAmount: '1', endAmount: '1' }],
      consideration,
    },
  };
}

test('Seaport 1.1–1.6 OrderComponents decode offer, ETH/WETH proceeds, and recipient', () => {
  for (const version of ['1.1', '1.2', '1.4', '1.5', '1.6']) {
    const decoded = decodeMarketplacePayload(
      seaport(
        [{ itemType: 0, token: ZeroAddress, identifierOrCriteria: '0', startAmount: parseEther('9.5').toString(), endAmount: parseEther('9.5').toString(), recipient: OWNER }],
        version,
      ),
      OWNER,
    );
    assert.ok(decoded);
    assert.equal(decoded!.venue, 'Seaport');
    assert.equal(decoded!.version, version);
    assert.equal(decoded!.zeroConsideration, false);
    assert.equal(decoded!.attackerRecipient, false);
    assert.match(decoded!.lines.join(' '), /you offer/);
    assert.match(decoded!.lines.join(' '), /9\.5 ETH/);
    assert.match(decoded!.lines.join(' '), new RegExp(OWNER));
  }
  const weth = decodeMarketplacePayload(
    seaport([{ itemType: 1, token: WETH, identifierOrCriteria: '0', startAmount: parseEther('2').toString(), endAmount: parseEther('2').toString(), recipient: OWNER }]),
    OWNER,
  );
  assert.match(weth!.lines.join(' '), /2 WETH/);
});

test('Seaport zero-consideration and attacker-recipient listings are flagged', () => {
  const zero = decodeMarketplacePayload(seaport([]), OWNER);
  assert.equal(zero!.zeroConsideration, true);
  assert.match(zero!.lines.join(' '), /nothing back/);
  const stolen = decodeMarketplacePayload(
    seaport([{ itemType: 0, token: ZeroAddress, identifierOrCriteria: '0', startAmount: parseEther('10').toString(), endAmount: parseEther('10').toString(), recipient: SCAMMER }]),
    OWNER,
  );
  assert.equal(stolen!.zeroConsideration, true);
  assert.equal(stolen!.attackerRecipient, true);
});

test('Seaport BulkOrder flattens nested trees', () => {
  const order = seaport([]).message;
  const decoded = decodeMarketplacePayload(
    { domain: { name: 'Seaport', version: '1.5' }, primaryType: 'BulkOrder', types: {}, message: { tree: [[order, order]] } },
    OWNER,
  );
  assert.equal(decoded!.primaryType, 'BulkOrder');
  assert.equal(decoded!.offers.length, 2);
  assert.equal(decoded!.zeroConsideration, true);
});

test('Blur and LooksRare listings decode price and recipient', () => {
  const blur = decodeMarketplacePayload(
    {
      domain: { name: 'Blur Exchange', version: '1.0' },
      primaryType: 'Order',
      message: { trader: OWNER, side: 1, collection: BAYC, tokenId: '9', amount: '1', paymentToken: ZeroAddress, price: parseEther('3').toString(), fees: [] },
    },
    OWNER,
  );
  assert.equal(blur!.venue, 'Blur');
  assert.equal(blur!.zeroConsideration, false);
  assert.match(blur!.lines.join(' '), /3 ETH/);
  const cheap = decodeMarketplacePayload(
    {
      domain: { name: 'Blur Exchange' },
      primaryType: 'Order',
      message: { trader: OWNER, side: 1, collection: BAYC, tokenId: '9', paymentToken: ZeroAddress, price: '0' },
    },
    OWNER,
  );
  assert.equal(cheap!.zeroConsideration, true);
  const looks = decodeMarketplacePayload(
    {
      domain: { name: 'LooksRare Exchange' },
      primaryType: 'Maker',
      message: { quoteType: 1, collection: BAYC, currency: WETH, price: parseEther('4').toString(), itemIds: ['1'], signer: OWNER },
    },
    OWNER,
  );
  assert.equal(looks!.venue, 'LooksRare');
  assert.match(looks!.lines.join(' '), /4 WETH/);
});

test('Permit and Permit2 decode spender, token, and unlimited amounts', () => {
  const permit2 = decodeMarketplacePayload(
    {
      domain: { name: 'Permit2', verifyingContract: PERMIT2 },
      primaryType: 'PermitSingle',
      message: { details: { token: USDC, amount: (2n ** 160n - 1n).toString(), expiration: '0', nonce: '0' }, spender: SCAMMER, sigDeadline: '0' },
    },
    OWNER,
  );
  assert.equal(permit2!.venue, 'Permit2');
  assert.equal(permit2!.unlimitedPermit, true);
  assert.equal(permit2!.permitSpender, SCAMMER);
  const limited = decodeMarketplacePayload(
    {
      domain: { name: 'USD Coin', verifyingContract: USDC },
      primaryType: 'Permit',
      message: { owner: OWNER, spender: SCAMMER, value: '1000', nonce: '0', deadline: '0' },
    },
    OWNER,
  );
  assert.equal(limited!.venue, 'Permit');
  assert.equal(limited!.unlimitedPermit, false);
  assert.match(limited!.lines.join(' '), /Spender/);
});
