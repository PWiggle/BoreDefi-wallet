import { getAddress } from 'ethers';

import { authenticatePasskey } from '../passkey/account';
import { AA_UNCONFIGURED_MESSAGE, readAaConfig } from '../passkey/config';
import type { PasskeyStore } from '../passkey/types';
import { sendRpc, getProvider } from '../rpc';
import type { ChainId } from '../chains';
import { requestPaymasterStub, sendUserOperation, estimateUserOperationGas } from './bundler';
import { encodeExecuteCalldata, encodeFactoryData, encodeSmartAccountSignature, emptyUserOperation, type UserOperationV07 } from './userop';
import { enforceSmartWalletGuards, smartWalletTxParams } from './guards';
import { hexToBytes32, signUserOperation } from './sign-userop';

export type SmartWalletSendResult = {
  hash: string;
  userOpHash: string;
  deployed: boolean;
};

export async function isAccountDeployed(address: string, chainId: ChainId): Promise<boolean> {
  try {
    const code = (await sendRpc(chainId, 'eth_getCode', [address, 'latest'])) as string;
    return typeof code === 'string' && code !== '0x' && code !== '0x0';
  } catch {
    return false;
  }
}

async function readNonce(sender: string, chainId: ChainId, entryPoint: string): Promise<bigint> {
  try {
    // getNonce(address,uint192) selector 0x35567e1a
    const data = `0x35567e1a${sender.slice(2).toLowerCase().padStart(64, '0')}${'0'.repeat(64)}`;
    const raw = (await sendRpc(chainId, 'eth_call', [{ to: entryPoint, data }, 'latest'])) as string;
    return raw && raw !== '0x' ? BigInt(raw) : 0n;
  } catch {
    return 0n;
  }
}

export async function buildSmartWalletUserOp(input: {
  sender: string;
  ownerQx: string;
  ownerQy: string;
  to: string;
  value: bigint;
  data?: string | null;
  chainId: ChainId;
  deployed: boolean;
}): Promise<UserOperationV07> {
  const config = readAaConfig();
  const provider = getProvider(input.chainId);
  const fee = await provider.getFeeData().catch(() => null);
  const nonce = await readNonce(input.sender, input.chainId, config.entryPoint);
  let op = emptyUserOperation({
    sender: input.sender,
    nonce,
    factory: input.deployed ? null : config.factory,
    factoryData: input.deployed ? null : encodeFactoryData(input.ownerQx, input.ownerQy),
    callData: encodeExecuteCalldata(getAddress(input.to), input.value, input.data ?? '0x'),
    maxFeePerGas: fee?.maxFeePerGas ?? 1_000_000_000n,
    maxPriorityFeePerGas: fee?.maxPriorityFeePerGas ?? 100_000_000n,
  });
  const sponsored = await requestPaymasterStub(op, input.chainId, config);
  if (sponsored) {
    op = {
      ...op,
      paymaster: sponsored.paymaster,
      paymasterVerificationGasLimit: sponsored.paymasterVerificationGasLimit,
      paymasterPostOpGasLimit: sponsored.paymasterPostOpGasLimit,
      paymasterData: sponsored.paymasterData,
    };
  }
  const estimated = await estimateUserOperationGas(op, config);
  if (estimated) {
    op = {
      ...op,
      callGasLimit: estimated.callGasLimit ?? op.callGasLimit,
      verificationGasLimit: estimated.verificationGasLimit ?? op.verificationGasLimit,
      preVerificationGas: estimated.preVerificationGas ?? op.preVerificationGas,
    };
  }
  return op;
}

export { signUserOperation };

/**
 * Review with Drainer Shield v2 + Vault Guard, then sign and submit a UserOperation.
 * Fail-closed: a blocked shield verdict never reaches the passkey.
 */
export async function sendSmartWalletCall(input: {
  store: PasskeyStore;
  sender: string;
  ownerQx: string;
  ownerQy: string;
  to: string;
  value: bigint;
  data?: string | null;
  chainId: ChainId;
  clearance?: string | null;
  origin?: string | null;
  prompt?: string;
}): Promise<SmartWalletSendResult> {
  await enforceSmartWalletGuards({
    method: 'eth_sendTransaction',
    params: smartWalletTxParams({ from: input.sender, to: input.to, value: input.value, data: input.data }),
    chainId: input.chainId,
    owner: input.sender,
    origin: input.origin,
    clearance: input.clearance,
  });

  const deployed = await isAccountDeployed(input.sender, input.chainId);
  const unsigned = await buildSmartWalletUserOp({
    sender: input.sender,
    ownerQx: input.ownerQx,
    ownerQy: input.ownerQy,
    to: input.to,
    value: input.value,
    data: input.data,
    chainId: input.chainId,
    deployed,
  });
  const signed = await signUserOperation(input.store, unsigned, input.chainId, input.prompt);
  const submitted = await sendUserOperation(signed.op);
  if (submitted.status !== 'submitted') {
    throw new Error(submitted.message || AA_UNCONFIGURED_MESSAGE);
  }
  return { hash: submitted.userOpHash, userOpHash: signed.userOpHash, deployed };
}

export async function signSmartWalletMessage(input: {
  store: PasskeyStore;
  sender: string;
  chainId: ChainId;
  method: string;
  params: unknown[];
  clearance?: string | null;
  origin?: string | null;
  prompt?: string;
}): Promise<string> {
  await enforceSmartWalletGuards({
    method: input.method,
    params: input.params,
    chainId: input.chainId,
    owner: input.sender,
    origin: input.origin,
    clearance: input.clearance,
  });
  const { keccak256, toUtf8Bytes } = await import('ethers');
  const payload = JSON.stringify({ method: input.method, params: input.params, sender: input.sender, chainId: input.chainId });
  const digest = keccak256(toUtf8Bytes(payload));
  const assertion = await authenticatePasskey({
    store: input.store,
    challenge: hexToBytes32(digest),
    prompt: input.prompt ?? 'Sign with your BoreDefi passkey',
  });
  return encodeSmartAccountSignature({
    ownerIndex: assertion.ownerIndex,
    signature: assertion.signature,
    authenticatorData: assertion.authenticatorData,
    clientDataJSON: assertion.clientDataJSON,
  });
}
