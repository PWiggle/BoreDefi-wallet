import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { btcText, SATS_PER_BTC } from './format';
import { bitcoinEnabled } from './config';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('btcText formats sats as BTC with eight decimal places', () => {
  assert.equal(btcText(0n), '0.00000000 BTC');
  assert.equal(btcText(SATS_PER_BTC), '1.00000000 BTC');
  assert.equal(btcText(50_000n), '0.00050000 BTC');
  assert.equal(btcText(-1n), '-0.00000001 BTC');
});

test('store builds only show Bitcoin when EXPO_PUBLIC_BITCOIN=1', () => {
  assert.equal(bitcoinEnabled('1', false), true);
  assert.equal(bitcoinEnabled('true', false), true);
  assert.equal(bitcoinEnabled(undefined, false), false);
  assert.equal(bitcoinEnabled('', false), false);
  assert.equal(bitcoinEnabled('0', true), false);
  const eas = JSON.parse(read('../../../eas.json'));
  assert.equal(eas.build.production.env.EXPO_PUBLIC_BITCOIN, '1');
  assert.equal(eas.build.production.env.EXPO_PUBLIC_PROOF_MODE, undefined);
  assert.equal(eas.build.preview.env.EXPO_PUBLIC_BITCOIN, '1');
});

test('Home shows a Bitcoin card (balance, receive, send) behind BITCOIN_ENABLED; Settings keeps its row', () => {
  const home = read('../../screens/HomeScreen.tsx');
  assert.match(home, /import \{ BitcoinHomeSection \} from '\.\.\/components\/BitcoinHomeSection'/);
  assert.match(home, /\{BITCOIN_ENABLED \? <BitcoinHomeSection \/> : null\}/);
  const card = read('../../components/BitcoinHomeSection.tsx');
  assert.match(card, /navigation\.navigate\('Bitcoin'\)/);
  assert.match(card, /btcText\(/);
  assert.match(card, /Native SegWit · tap to receive or send/);
  assert.match(card, /accessibilityLabel="Receive Bitcoin"/);
  assert.match(card, /accessibilityLabel="Send Bitcoin"/);
  // Home must not burn a fresh receive address just by opening the wallet.
  assert.doesNotMatch(card, /saveBtcLastShown/);
  assert.doesNotMatch(card, /pickReceiveIndex/);
  const settings = read('../../screens/SettingsScreen.tsx');
  assert.match(settings, /BITCOIN_ENABLED \? \(/);
  assert.match(settings, /label="Bitcoin"/);
  assert.match(settings, /navigate\('Bitcoin'\)/);
});
