import { AbiCoder, concat, getAddress, keccak256, toBeHex, toUtf8Bytes, zeroPadValue } from 'ethers';

import { ENTRY_POINT_V07 } from '../passkey/config';

/** ERC-4337 v0.7 UserOperation (unpacked RPC form). */
export type UserOperationV07 = {
  sender: string;
  nonce: bigint;
  factory: string | null;
  factoryData: string | null;
  callData: string;
  callGasLimit: bigint;
  verificationGasLimit: bigint;
  preVerificationGas: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  paymaster: string | null;
  paymasterVerificationGasLimit: bigint;
  paymasterPostOpGasLimit: bigint;
  paymasterData: string | null;
  signature: string;
};

export type UserOperationRpc = {
  sender: string;
  nonce: string;
  factory?: string;
  factoryData?: string;
  callData: string;
  callGasLimit: string;
  verificationGasLimit: string;
  preVerificationGas: string;
  maxFeePerGas: string;
  maxPriorityFeePerGas: string;
  paymaster?: string;
  paymasterVerificationGasLimit?: string;
  paymasterPostOpGasLimit?: string;
  paymasterData?: string;
  signature: string;
};

const EXECUTE_SELECTOR = '0xb61d27f6'; // execute(address,uint256,bytes)

export function encodeExecuteCalldata(to: string, value: bigint, data: string): string {
  const coder = AbiCoder.defaultAbiCoder();
  const payload = data && data !== '0x' ? data : '0x';
  return concat([EXECUTE_SELECTOR, coder.encode(['address', 'uint256', 'bytes'], [getAddress(to), value, payload])]);
}

export function encodeFactoryData(qx: string, qy: string): string {
  // createAccount(bytes32,bytes32)
  const selector = keccak256(toUtf8Bytes('createAccount(bytes32,bytes32)')).slice(0, 10);
  return concat([selector, AbiCoder.defaultAbiCoder().encode(['bytes32', 'bytes32'], [qx, qy])]);
}

export function emptyUserOperation(partial: Partial<UserOperationV07> & Pick<UserOperationV07, 'sender' | 'callData'>): UserOperationV07 {
  return {
    sender: getAddress(partial.sender),
    nonce: partial.nonce ?? 0n,
    factory: partial.factory ?? null,
    factoryData: partial.factoryData ?? null,
    callData: partial.callData,
    callGasLimit: partial.callGasLimit ?? 200_000n,
    verificationGasLimit: partial.verificationGasLimit ?? 500_000n,
    preVerificationGas: partial.preVerificationGas ?? 80_000n,
    maxFeePerGas: partial.maxFeePerGas ?? 1_000_000_000n,
    maxPriorityFeePerGas: partial.maxPriorityFeePerGas ?? 100_000_000n,
    paymaster: partial.paymaster ?? null,
    paymasterVerificationGasLimit: partial.paymasterVerificationGasLimit ?? 0n,
    paymasterPostOpGasLimit: partial.paymasterPostOpGasLimit ?? 0n,
    paymasterData: partial.paymasterData ?? null,
    signature: partial.signature ?? '0x',
  };
}

function packUint(value: bigint): string {
  return zeroPadValue(toBeHex(value), 32);
}

function pack128Pair(high: bigint, low: bigint): string {
  const hi = zeroPadValue(toBeHex(high), 16);
  const lo = zeroPadValue(toBeHex(low), 16);
  return concat([hi, lo]);
}

/** Packed initCode = factory ++ factoryData, or empty when the account is already deployed. */
export function packedInitCode(op: UserOperationV07): string {
  if (!op.factory) {
    return '0x';
  }
  return concat([op.factory, op.factoryData ?? '0x']);
}

export function packedPaymasterAndData(op: UserOperationV07): string {
  if (!op.paymaster) {
    return '0x';
  }
  return concat([
    op.paymaster,
    zeroPadValue(toBeHex(op.paymasterVerificationGasLimit), 16),
    zeroPadValue(toBeHex(op.paymasterPostOpGasLimit), 16),
    op.paymasterData ?? '0x',
  ]);
}

/**
 * ERC-4337 v0.7 userOpHash:
 * keccak256(abi.encode(keccak256(pack(op)), entryPoint, chainId))
 */
export function hashUserOperation(
  op: UserOperationV07,
  chainId: number,
  entryPoint: string = ENTRY_POINT_V07,
): string {
  const coder = AbiCoder.defaultAbiCoder();
  const packed = coder.encode(
    [
      'address',
      'uint256',
      'bytes32',
      'bytes32',
      'bytes32',
      'uint256',
      'bytes32',
      'bytes32',
    ],
    [
      getAddress(op.sender),
      op.nonce,
      keccak256(packedInitCode(op)),
      keccak256(op.callData),
      pack128Pair(op.verificationGasLimit, op.callGasLimit),
      op.preVerificationGas,
      pack128Pair(op.maxFeePerGas, op.maxPriorityFeePerGas),
      keccak256(packedPaymasterAndData(op)),
    ],
  );
  return keccak256(coder.encode(['bytes32', 'address', 'uint256'], [keccak256(packed), getAddress(entryPoint), chainId]));
}

export function userOperationToRpc(op: UserOperationV07): UserOperationRpc {
  const rpc: UserOperationRpc = {
    sender: op.sender,
    nonce: toBeHex(op.nonce),
    callData: op.callData,
    callGasLimit: toBeHex(op.callGasLimit),
    verificationGasLimit: toBeHex(op.verificationGasLimit),
    preVerificationGas: toBeHex(op.preVerificationGas),
    maxFeePerGas: toBeHex(op.maxFeePerGas),
    maxPriorityFeePerGas: toBeHex(op.maxPriorityFeePerGas),
    signature: op.signature,
  };
  if (op.factory) {
    rpc.factory = op.factory;
    rpc.factoryData = op.factoryData ?? '0x';
  }
  if (op.paymaster) {
    rpc.paymaster = op.paymaster;
    rpc.paymasterVerificationGasLimit = toBeHex(op.paymasterVerificationGasLimit);
    rpc.paymasterPostOpGasLimit = toBeHex(op.paymasterPostOpGasLimit);
    rpc.paymasterData = op.paymasterData ?? '0x';
  }
  return rpc;
}

export function encodeSmartAccountSignature(input: {
  ownerIndex: number;
  signature: string;
  authenticatorData?: string | null;
  clientDataJSON?: string | null;
}): string {
  return AbiCoder.defaultAbiCoder().encode(
    ['uint256', 'bytes', 'bytes', 'bytes'],
    [
      input.ownerIndex,
      input.signature,
      input.authenticatorData ?? '0x',
      input.clientDataJSON ? utf8ToHex(input.clientDataJSON) : '0x',
    ],
  );
}

function utf8ToHex(text: string): string {
  return `0x${Array.from(toUtf8Bytes(text), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** Silence unused packUint if tree-shaken; kept for packed encoding tests. */
export function packUserOpUint(value: bigint): string {
  return packUint(value);
}
