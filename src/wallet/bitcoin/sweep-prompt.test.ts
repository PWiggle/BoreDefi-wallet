import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import type { BtcKey } from './derive';
import { leftoverOnSpentAddresses, planSend, planSweep, type SpendableUtxo } from './send';

const key = (address: string, index: number): BtcKey => ({ address, script: new Uint8Array(22), publicKey: new Uint8Array(33), index, change: false, path: `m/84'/0'/0'/0/${index}` });
const A = key('bc1qa', 0);
const B = key('bc1qb', 1);
const u = (txid: string, value: bigint, k: BtcKey): SpendableUtxo => ({ txid: txid.repeat(64).slice(0, 64), vout: 0, value, confirmed: true, key: k });
const TO = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';

test('after a send, coins left on the address it spent from are flagged for a sweep', () => {
  const all = [u('1', 500_000n, A), u('2', 40_000n, A), u('3', 70_000n, B)];
  const plan = planSend(all, TO, 100_000n, 2);
  assert.deepEqual(plan.inputs.map((i) => i.key.address), ['bc1qa']);
  const left = leftoverOnSpentAddresses(all, plan);
  assert.deepEqual(left.addresses, ['bc1qa']);
  assert.equal(left.sats, 40_000n, 'B was never spent from, so its key is still hidden');
});

test('nothing left behind -> no prompt', () => {
  const all = [u('1', 500_000n, A), u('3', 70_000n, B)];
  const left = leftoverOnSpentAddresses(all, planSend(all, TO, 100_000n, 2));
  assert.equal(left.sats, 0n);
  assert.deepEqual(left.addresses, []);
});

test('the sweep moves exactly the flagged coins', () => {
  const all = [u('1', 500_000n, A), u('2', 40_000n, A), u('3', 70_000n, B)];
  const left = leftoverOnSpentAddresses(all, planSend(all, TO, 100_000n, 2));
  const spent = new Set(['1'.repeat(64)]);
  const remaining = all.filter((x) => !spent.has(x.txid) && left.addresses.includes(x.key.address));
  const sweep = planSweep(remaining, TO, 2);
  assert.equal(sweep.inputs.length, 1);
  assert.equal(sweep.amount + sweep.fee, 40_000n);
});

test('BitcoinScreen offers "Move the rest to a fresh address" after a send', () => {
  const src = readFileSync(new URL('../../screens/BitcoinScreen.tsx', import.meta.url), 'utf8');
  assert.match(src, /leftoverOnSpentAddresses\(utxos, p\)/);
  assert.match(src, /Move the rest to a fresh address/);
  assert.match(src, /review\(true, afterSend\.addresses\)/);
});
