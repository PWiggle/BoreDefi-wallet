import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';

/**
 * Known-answer tests for the exact post-quantum code the wallet ships (@noble/post-quantum, pinned).
 * ML-KEM-768 (FIPS 203) and ML-DSA-65 (FIPS 204) vectors come from NIST's ACVP server; the hybrid
 * ML-KEM-768+X25519 (X-Wing) vectors come from draft-connolly-cfrg-xwing-kem-10. Large outputs are
 * compared by SHA-256 to keep the fixture small. These are public test values, not wallet keys.
 */
type Kat = {
  mlkem768: {
    keyGen: { tcId: number; d: string; z: string; ekSha256: string; dkSha256: string }[];
    encap: { tcId: number; ek: string; m: string; cSha256: string; k: string }[];
    decap: { tcId: number; dk: string; c: string; k: string }[];
  };
  mldsa65: {
    keyGen: { tcId: number; seed: string; pkSha256: string; skSha256: string }[];
    sigVer: { tcId: number; pk: string; message: string; context: string; signature: string; testPassed: boolean }[];
  };
  xwing: { vectors: { seed: string; pkSha256: string; eseed: string; ctSha256: string; ss: string }[] };
};

const kat = JSON.parse(readFileSync(join(__dirname, 'kat', 'nist-acvp-pq.json'), 'utf8')) as Kat;
const h = (b: Uint8Array) => bytesToHex(sha256(b));
const lc = (s: string) => s.toLowerCase();

test('pinned @noble/post-quantum version is exactly 0.7.1', () => {
  const pkg = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
  assert.equal(pkg.dependencies['@noble/post-quantum'], '0.7.1');
  const installed = JSON.parse(readFileSync(join(__dirname, '..', '..', 'node_modules', '@noble', 'post-quantum', 'package.json'), 'utf8')) as { version: string };
  assert.equal(installed.version, '0.7.1');
});

test('NIST ACVP ML-KEM-768 keyGen', () => {
  assert.ok(kat.mlkem768.keyGen.length >= 3);
  for (const v of kat.mlkem768.keyGen) {
    const { publicKey, secretKey } = ml_kem768.keygen(hexToBytes(v.d + v.z));
    assert.equal(h(publicKey), v.ekSha256, `tc ${v.tcId} ek`);
    assert.equal(h(secretKey), v.dkSha256, `tc ${v.tcId} dk`);
  }
});

test('NIST ACVP ML-KEM-768 encapsulation', () => {
  for (const v of kat.mlkem768.encap) {
    const { cipherText, sharedSecret } = ml_kem768.encapsulate(hexToBytes(v.ek), hexToBytes(v.m));
    assert.equal(h(cipherText), v.cSha256, `tc ${v.tcId} c`);
    assert.equal(bytesToHex(sharedSecret), lc(v.k), `tc ${v.tcId} k`);
  }
});

test('NIST ACVP ML-KEM-768 decapsulation (valid and implicit-reject)', () => {
  assert.ok(kat.mlkem768.decap.length >= 1);
  for (const v of kat.mlkem768.decap) {
    assert.equal(bytesToHex(ml_kem768.decapsulate(hexToBytes(v.c), hexToBytes(v.dk))), lc(v.k), `tc ${v.tcId}`);
  }
});

test('NIST ACVP ML-DSA-65 keyGen', () => {
  for (const v of kat.mldsa65.keyGen) {
    const { publicKey, secretKey } = ml_dsa65.keygen(hexToBytes(v.seed));
    assert.equal(h(publicKey), v.pkSha256, `tc ${v.tcId} pk`);
    assert.equal(h(secretKey), v.skSha256, `tc ${v.tcId} sk`);
  }
});

test('NIST ACVP ML-DSA-65 sigVer (pure, external, with context): accepts valid, rejects modified', () => {
  assert.ok(kat.mldsa65.sigVer.some((v) => v.testPassed) && kat.mldsa65.sigVer.some((v) => !v.testPassed));
  for (const v of kat.mldsa65.sigVer) {
    let ok = false;
    try {
      ok = ml_dsa65.verify(hexToBytes(v.signature), hexToBytes(v.message), hexToBytes(v.pk), { context: hexToBytes(v.context) });
    } catch {
      ok = false;
    }
    assert.equal(ok, v.testPassed, `tc ${v.tcId}`);
  }
});

test('X-Wing (ML-KEM-768+X25519) draft-10 vectors: keygen, encapsulate, decapsulate', () => {
  assert.equal(kat.xwing.vectors.length, 3);
  for (const v of kat.xwing.vectors) {
    const { publicKey, secretKey } = ml_kem768_x25519.keygen(hexToBytes(v.seed));
    assert.equal(h(publicKey), v.pkSha256);
    const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(publicKey, hexToBytes(v.eseed));
    assert.equal(h(cipherText), v.ctSha256);
    assert.equal(bytesToHex(sharedSecret), v.ss);
    assert.equal(bytesToHex(ml_kem768_x25519.decapsulate(cipherText, secretKey)), v.ss);
  }
});
