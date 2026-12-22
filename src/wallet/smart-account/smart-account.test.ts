import assert from 'node:assert/strict';
import test from 'node:test';

import { generateP256Keypair } from '../passkey/p256';
import { createMemoryPasskeyStore } from '../passkey/memory-store';
import { createPasskeyAccount } from '../passkey/account';
import { sendUserOperation } from './bundler';
import { deriveCounterfactualAccount } from './derive';
import {
  emptyUserOperation,
  encodeExecuteCalldata,
  encodeFactoryData,
  encodeSmartAccountSignature,
  hashUserOperation,
  userOperationToRpc,
} from './userop';
import { signUserOperation } from './sign-userop';

test('counterfactual address is deterministic for a P-256 owner and changes with the key', () => {
  const a = generateP256Keypair();
  const b = generateP256Keypair();
  const first = deriveCounterfactualAccount(a.publicKey.uncompressedHex);
  const again = deriveCounterfactualAccount(a.publicKey.uncompressedHex);
  const other = deriveCounterfactualAccount(b.publicKey.uncompressedHex);
  assert.equal(first.address, again.address);
  assert.notEqual(first.address, other.address);
  assert.match(first.address, /^0x[0-9a-fA-F]{40}$/);
  assert.equal(first.salt, again.salt);
});

test('ERC-4337 v0.7 UserOperation hashes, packs RPC fields, and includes factory data when undeployed', () => {
  const keys = generateP256Keypair();
  const account = deriveCounterfactualAccount(keys.publicKey.uncompressedHex);
  const callData = encodeExecuteCalldata('0x9858EfFD232B4033E47d90003D41EC34EcaEda94', 1n, '0x');
  const op = emptyUserOperation({
    sender: account.address,
    nonce: 0n,
    factory: account.factory,
    factoryData: encodeFactoryData(keys.publicKey.x, keys.publicKey.y),
    callData,
  });
  const hash = hashUserOperation(op, 8453);
  assert.match(hash, /^0x[0-9a-f]{64}$/);
  assert.equal(hashUserOperation(op, 8453), hash);
  assert.notEqual(hashUserOperation(op, 1), hash);
  const rpc = userOperationToRpc(op);
  assert.equal(rpc.sender, account.address);
  assert.equal(rpc.factory, account.factory);
  assert.ok(rpc.factoryData);
  const deployed = emptyUserOperation({ sender: account.address, callData, factory: null });
  assert.equal(userOperationToRpc(deployed).factory, undefined);
});

test('UserOperation signing uses the passkey and does not put the private key in the signature blob', async () => {
  const store = createMemoryPasskeyStore();
  const account = await createPasskeyAccount({ store, preferWebAuthn: false });
  const owner = account.owners[0]!;
  const op = emptyUserOperation({
    sender: account.address,
    callData: encodeExecuteCalldata('0x9858EfFD232B4033E47d90003D41EC34EcaEda94', 0n, '0x'),
    factory: account.factory,
    factoryData: encodeFactoryData(owner.publicKey.x, owner.publicKey.y),
  });
  const signed = await signUserOperation(store, op, 8453, 'test');
  assert.notEqual(signed.op.signature, '0x');
  assert.match(signed.userOpHash, /^0x[0-9a-f]{64}$/);
  const priv = [...store.keys.values()][0]!;
  assert.equal(signed.op.signature.includes(priv), false);
  const encoded = encodeSmartAccountSignature({ ownerIndex: 0, signature: '0x' + '11'.repeat(64) });
  assert.match(encoded, /^0x/);
});

test('bundler client fails closed when unconfigured or offline', async () => {
  const op = emptyUserOperation({
    sender: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94',
    callData: '0x',
  });
  const unconfigured = await sendUserOperation(op, {
    rpId: 'boredefi.com',
    bundlerUrl: null,
    paymasterUrl: null,
    entryPoint: '0x0000000071727De22E5E9d8BAf0edAc6f37da032',
    factory: '0xb0def10000000000000000000000000000004337',
    bundlerConfigured: false,
    paymasterConfigured: false,
  });
  assert.equal(unconfigured.status, 'unconfigured');

  const offline = await sendUserOperation(
    op,
    {
      rpId: 'boredefi.com',
      bundlerUrl: 'https://bundler.example',
      paymasterUrl: null,
      entryPoint: '0x0000000071727De22E5E9d8BAf0edAc6f37da032',
      factory: '0xb0def10000000000000000000000000000004337',
      bundlerConfigured: true,
      paymasterConfigured: false,
    },
    (async () => {
      throw new Error('fetch failed');
    }) as typeof fetch,
  );
  assert.equal(offline.status, 'offline');
});
