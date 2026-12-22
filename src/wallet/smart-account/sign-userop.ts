import { authenticatePasskey } from '../passkey/account';
import { readAaConfig } from '../passkey/config';
import type { PasskeyStore } from '../passkey/types';
import type { ChainId } from '../chains';
import { encodeSmartAccountSignature, hashUserOperation, type UserOperationV07 } from './userop';

function hexToBytes32(hash: string): Uint8Array {
  const clean = hash.startsWith('0x') ? hash.slice(2) : hash;
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function signUserOperation(
  store: PasskeyStore,
  op: UserOperationV07,
  chainId: ChainId,
  prompt = 'Sign with your BoreDefi passkey',
): Promise<{ op: UserOperationV07; userOpHash: string }> {
  const config = readAaConfig();
  const userOpHash = hashUserOperation(op, chainId, config.entryPoint);
  const assertion = await authenticatePasskey({
    store,
    challenge: hexToBytes32(userOpHash),
    prompt,
  });
  const signature = encodeSmartAccountSignature({
    ownerIndex: assertion.ownerIndex,
    signature: assertion.signature,
    authenticatorData: assertion.authenticatorData,
    clientDataJSON: assertion.clientDataJSON,
  });
  return { op: { ...op, signature }, userOpHash };
}

export { hexToBytes32 };
