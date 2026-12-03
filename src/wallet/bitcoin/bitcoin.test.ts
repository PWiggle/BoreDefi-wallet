import assert from 'node:assert/strict';
import test from 'node:test';

import * as btc from '@scure/btc-signer';

import { classify, freshReceive, GAP_LIMIT, netForWallet, scanAccount } from './account';
import { bitcoinEnabled } from './config';
import { btcAccount, btcKeyAt, isBtcAddress } from './derive';
import { createEsplora, type AddrStats } from './esplora';
import { buildSignedTx, DUST_SATS, estimateVbytes, planSend } from './send';
import { mnemonicToSeed } from '../mnemonic';

// BIP39/BIP84 public test vector phrase. Never funded.
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

async function account() {
  return btcAccount(await mnemonicToSeed(PHRASE));
}

test('BIP84 vector: first receive and change addresses', async () => {
  const a = await account();
  assert.equal(btcKeyAt(a, 0).address, 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
  assert.equal(btcKeyAt(a, 1).address, 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g');
  assert.equal(btcKeyAt(a, 0, true).address, 'bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el');
  assert.ok(isBtcAddress('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'));
  assert.equal(isBtcAddress('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyx'), false);
  assert.equal(isBtcAddress('0x9858EfFD232B4033E47d90003D41EC34EcaEda94'), false);
});

const zero: AddrStats = { funded: 0, fundedSum: 0n, spent: 0, spentSum: 0n, txCount: 0, mempoolTx: 0 };

function fakeFetch(used: Map<string, Partial<Record<string, number>>>) {
  return async (url: string) => {
    const m = url.match(/\/address\/([^/]+)$/);
    if (m) {
      const u = used.get(m[1]);
      const body = { chain_stats: { funded_txo_count: u?.funded ?? 0, funded_txo_sum: u?.sum ?? 0, spent_txo_count: u?.spent ?? 0, spent_txo_sum: u?.spentSum ?? 0, tx_count: u?.tx ?? 0 }, mempool_stats: { funded_txo_count: 0, funded_txo_sum: 0, spent_txo_count: 0, spent_txo_sum: 0, tx_count: 0 } };
      return { ok: true, status: 200, json: async () => body, text: async () => '' };
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
}

test('scan honours the gap limit, finds balance, and hands out a never-used receive address', async () => {
  const a = await account();
  const a0 = btcKeyAt(a, 0).address, a3 = btcKeyAt(a, 3).address;
  const used = new Map([[a0, { funded: 1, sum: 50_000, tx: 1 }], [a3, { funded: 2, sum: 30_000, tx: 2 }]]);
  const api = createEsplora(fakeFetch(used) as never, ['http://x']);
  const scan = await scanAccount(a, api);
  assert.equal(scan.balance, 80_000n);
  assert.equal(scan.nextReceiveIndex, 4);
  assert.equal(scan.receive.length, 4 + GAP_LIMIT);
  assert.equal(scan.receive.find((r) => r.address === a3)!.reused, true);
  assert.equal(freshReceive(a, scan, 0).index, 4);
  assert.equal(freshReceive(a, scan, 1).index, 5);
  assert.notEqual(freshReceive(a, scan, 1).address, freshReceive(a, scan, 0).address);
});

test('exposed public key = an address that has spent; reuse = funded twice', async () => {
  const a = await account();
  const k = btcKeyAt(a, 0);
  const spent = classify(k, { ...zero, funded: 1, fundedSum: 1000n, spent: 1, spentSum: 1000n, txCount: 2 });
  assert.equal(spent.pubkeyExposed, true);
  assert.equal(spent.balance, 0n);
  assert.equal(classify(k, { ...zero, funded: 1, fundedSum: 5n, txCount: 1 }).pubkeyExposed, false);
});

test('plan: largest-first, change, dust-to-fee, insufficient funds, bad inputs', async () => {
  const a = await account();
  const key = btcKeyAt(a, 0);
  const to = btcKeyAt(a, 7).address;
  const u = (value: bigint, n: number) => ({ txid: n.toString(16).padStart(64, '0'), vout: 0, value, confirmed: true, key });
  const p = planSend([u(10_000n, 1), u(100_000n, 2)], to, 20_000n, 5);
  assert.equal(p.inputs.length, 1);
  assert.equal(p.fee, BigInt(estimateVbytes(1, 2) * 5));
  assert.equal(p.fee + p.change + p.amount, 100_000n);
  const tight = planSend([u(20_300n, 3)], to, 20_000n, 1);
  assert.equal(tight.change, 0n);
  assert.equal(tight.fee, 300n);
  assert.throws(() => planSend([u(1000n, 4)], to, 20_000n, 2), /Not enough/);
  assert.throws(() => planSend([u(1000n, 4)], 'nope', 500n, 2), /valid Bitcoin address/);
  assert.throws(() => planSend([u(1000n, 4)], to, DUST_SATS - 1n, 2), /dust/);
});

test('signed tx is valid segwit, pays the right outputs, and fee matches', async () => {
  const a = await account();
  const k0 = btcKeyAt(a, 0), change = btcKeyAt(a, 0, true);
  const to = btcKeyAt(a, 9).address;
  const utxo = { txid: 'aa'.repeat(32), vout: 1, value: 100_000n, confirmed: true, key: k0 };
  const plan = planSend([utxo], to, 40_000n, 3);
  const { hex, txid } = buildSignedTx(a, plan, to, change);
  const tx = btc.Transaction.fromRaw(Buffer.from(hex, 'hex'));
  assert.equal(tx.id, txid);
  assert.equal(tx.inputsLength, 1);
  assert.equal(tx.outputsLength, 2);
  const outs = [0, 1].map((i) => tx.getOutput(i));
  assert.equal(outs[0].amount, 40_000n);
  assert.equal(outs[1].amount, plan.change);
  assert.equal(100_000n - outs[0].amount! - outs[1].amount!, plan.fee);
  assert.ok(tx.getInput(0).finalScriptWitness?.length === 2, 'p2wpkh witness: sig + pubkey');
  assert.ok(Math.abs(tx.vsize - plan.vbytes) <= 3, `vsize ${tx.vsize} vs estimate ${plan.vbytes}`);
});

test('netForWallet and flag logic', () => {
  const mine = new Set(['m1']);
  const tx = { txid: 't', confirmed: true, time: 1, vin: [{ addr: 'm1', value: 10n }], vout: [{ addr: 'x', value: 6n }, { addr: 'm1', value: 3n }] };
  assert.equal(netForWallet(tx, mine), -7n);
  assert.equal(bitcoinEnabled('1', false), true);
  assert.equal(bitcoinEnabled(undefined, false), false);
  assert.equal(bitcoinEnabled('0', true), false);
});

test('esplora falls back to the second server', async () => {
  let calls: string[] = [];
  const f = async (url: string) => {
    calls.push(url);
    if (url.startsWith('http://bad')) throw new Error('down');
    return { ok: true, status: 200, json: async () => ({ chain_stats: { funded_txo_count: 1, funded_txo_sum: 5, spent_txo_count: 0, spent_txo_sum: 0, tx_count: 1 }, mempool_stats: { funded_txo_count: 0, funded_txo_sum: 0, spent_txo_count: 0, spent_txo_sum: 0, tx_count: 0 } }), text: async () => '' };
  };
  const s = await createEsplora(f as never, ['http://bad', 'http://good']).addressStats('bc1q');
  assert.equal(s.fundedSum, 5n);
  assert.equal(calls.length, 2);
});

test('pickReceiveIndex: always new, never beyond the gap limit', async () => {
  const { pickReceiveIndex } = await import('./account');
  assert.equal(pickReceiveIndex(4, null), 4);
  assert.equal(pickReceiveIndex(4, 4), 5);
  assert.equal(pickReceiveIndex(4, 2), 4);
  assert.equal(pickReceiveIndex(0, 100), 8);
});
