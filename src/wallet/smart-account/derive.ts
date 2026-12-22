import { AbiCoder, getAddress, getCreate2Address, keccak256, toUtf8Bytes } from 'ethers';

import { parsePublicKey, type P256PublicKey } from '../passkey/p256';
import { DEFAULT_AA_FACTORY, readAaConfig } from '../passkey/config';

const ACCOUNT_DOMAIN = keccak256(toUtf8Bytes('BoreDefiSmartAccount.v1'));

export type CounterfactualAccount = {
  address: string;
  factory: string;
  salt: string;
  initCodeHash: string;
  owner: P256PublicKey;
  index: number;
};

/**
 * Deterministic CREATE2 address for a P-256 owner.
 *
 *   salt         = keccak256(abi.encode(qx, qy, index))
 *   initCodeHash = keccak256(abi.encode(domain, qx, qy))
 *   address      = CREATE2(factory, salt, initCodeHash)
 *
 * The factory may be undeployed: the address is still stable and can receive funds.
 */
export function deriveCounterfactualAccount(
  ownerUncompressedHex: string,
  options?: { factory?: string; index?: number },
): CounterfactualAccount {
  const owner = parsePublicKey(ownerUncompressedHex);
  const factory = getAddress(options?.factory ?? readAaConfig().factory ?? DEFAULT_AA_FACTORY);
  const index = options?.index ?? 0;
  const coder = AbiCoder.defaultAbiCoder();
  const salt = keccak256(coder.encode(['bytes32', 'bytes32', 'uint256'], [owner.x, owner.y, index]));
  const initCodeHash = keccak256(coder.encode(['bytes32', 'bytes32', 'bytes32'], [ACCOUNT_DOMAIN, owner.x, owner.y]));
  const address = getCreate2Address(factory, salt, initCodeHash);
  return { address, factory, salt, initCodeHash, owner, index };
}

export function isSmartAccountAddress(value: string): boolean {
  try {
    return getAddress(value) === value || getAddress(value).toLowerCase() === value.toLowerCase();
  } catch {
    return false;
  }
}
