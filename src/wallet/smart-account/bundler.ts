import { AA_UNCONFIGURED_MESSAGE, readAaConfig, type AaRuntimeConfig } from '../passkey/config';
import { userOperationToRpc, type UserOperationV07 } from './userop';

export type BundlerSendResult =
  | { status: 'submitted'; userOpHash: string }
  | { status: 'unconfigured'; message: string }
  | { status: 'offline'; message: string }
  | { status: 'error'; message: string };

export type PaymasterStub = {
  paymaster: string;
  paymasterVerificationGasLimit: bigint;
  paymasterPostOpGasLimit: bigint;
  paymasterData: string;
};

async function jsonRpc(url: string, method: string, params: unknown[], fetchImpl: typeof fetch): Promise<unknown> {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!response.ok) {
    throw new Error(`Bundler HTTP ${response.status}`);
  }
  const body = (await response.json()) as { result?: unknown; error?: { message?: string } };
  if (body.error) {
    throw new Error(body.error.message || 'Bundler request failed.');
  }
  return body.result;
}

export async function requestPaymasterStub(
  op: UserOperationV07,
  chainId: number,
  config: AaRuntimeConfig = readAaConfig(),
  fetchImpl: typeof fetch = fetch,
): Promise<PaymasterStub | null> {
  if (!config.paymasterUrl) {
    return null;
  }
  try {
    const result = (await jsonRpc(
      config.paymasterUrl,
      'pm_sponsorUserOperation',
      [userOperationToRpc(op), config.entryPoint, { chainId: `0x${chainId.toString(16)}` }],
      fetchImpl,
    )) as Partial<PaymasterStub> | null;
    if (!result?.paymaster || !result.paymasterData) {
      return null;
    }
    return {
      paymaster: result.paymaster,
      paymasterVerificationGasLimit: BigInt(result.paymasterVerificationGasLimit ?? 100_000),
      paymasterPostOpGasLimit: BigInt(result.paymasterPostOpGasLimit ?? 50_000),
      paymasterData: result.paymasterData,
    };
  } catch {
    // Sponsorship is optional. The user can still pay gas from the smart account.
    return null;
  }
}

export async function sendUserOperation(
  op: UserOperationV07,
  config: AaRuntimeConfig = readAaConfig(),
  fetchImpl: typeof fetch = fetch,
): Promise<BundlerSendResult> {
  if (!config.bundlerUrl) {
    return { status: 'unconfigured', message: AA_UNCONFIGURED_MESSAGE };
  }
  try {
    const result = await jsonRpc(
      config.bundlerUrl,
      'eth_sendUserOperation',
      [userOperationToRpc(op), config.entryPoint],
      fetchImpl,
    );
    if (typeof result !== 'string' || !result.startsWith('0x')) {
      return { status: 'error', message: 'Bundler did not return a UserOperation hash.' };
    }
    return { status: 'submitted', userOpHash: result };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Bundler request failed.';
    if (/network|fetch|offline|failed to fetch|ENOTFOUND|ECONN/i.test(message)) {
      return { status: 'offline', message: 'The bundler could not be reached. Nothing was sent.' };
    }
    return { status: 'error', message };
  }
}

export async function estimateUserOperationGas(
  op: UserOperationV07,
  config: AaRuntimeConfig = readAaConfig(),
  fetchImpl: typeof fetch = fetch,
): Promise<Partial<Pick<UserOperationV07, 'callGasLimit' | 'verificationGasLimit' | 'preVerificationGas'>> | null> {
  if (!config.bundlerUrl) {
    return null;
  }
  try {
    const result = (await jsonRpc(
      config.bundlerUrl,
      'eth_estimateUserOperationGas',
      [userOperationToRpc(op), config.entryPoint],
      fetchImpl,
    )) as Record<string, string> | null;
    if (!result) {
      return null;
    }
    return {
      callGasLimit: result.callGasLimit ? BigInt(result.callGasLimit) : undefined,
      verificationGasLimit: result.verificationGasLimit ? BigInt(result.verificationGasLimit) : undefined,
      preVerificationGas: result.preVerificationGas ? BigInt(result.preVerificationGas) : undefined,
    };
  } catch {
    return null;
  }
}
