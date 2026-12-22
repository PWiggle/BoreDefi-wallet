import { getAddress, type TransactionRequest } from 'ethers';

import { logger } from '../logger';
import { type ChainId } from './chains';
import { assertProtectedClearance } from './protected-guard';
import { evaluateProtectedRequest } from './protected-runtime';
import { reviewDappRequest } from './request-review';
import { assertShieldClearance } from './shield';
import { resolveGasLimit, sendWithBufferedGas } from './gas-limit';
import { connectedWallet } from './rpc';
import { nativePasskeyStore } from './passkey/native-store';
import { sendSmartWalletCall, signSmartWalletMessage } from './smart-account/send';
import { solanaKeypairFromMnemonic, signSolanaMessage } from './solana/derive';
import { signSolanaWcMessage, signSolanaWcTransaction } from './solana/wc-solana';
import { hexToUtf8, parseSwitchChainId, pickSignMessage } from './wc';

export const ETH_SIGN_BLOCKED = 'Blocked: eth_sign can sign anything blind, so BoreDefi never signs it. Ask the site to use personal_sign or typed data.';

export type WalletConnectRequestResult =
  | { kind: 'signature' | 'hash' | 'accounts' | 'switched'; value: string | string[] | true }
  | { kind: 'solana'; value: { signature: string; transaction?: string } }
  | { kind: 'switch'; chainId: ChainId };

function parseTypedData(raw: unknown): { domain: Record<string, unknown>; types: Record<string, unknown[]>; message: Record<string, unknown> } {
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Typed data is invalid.');
  }
  const data = parsed as {
    domain?: Record<string, unknown>;
    types?: Record<string, unknown[]>;
    message?: Record<string, unknown>;
  };
  if (!data.domain || !data.types || !data.message) {
    throw new Error('Typed data is incomplete.');
  }
  const types = { ...data.types };
  delete types.EIP712Domain;
  return { domain: data.domain, types, message: data.message };
}

export async function handleWalletConnectRequest(input: {
  mnemonic: string | null;
  address: string;
  method: string;
  params: unknown[];
  chainId: ChainId;
  /** Fingerprint returned by the red protected-asset warning after typed confirm + re-auth. */
  clearance?: string | null;
  /** Solana address (same phrase, m/44'/501'/0'/0'). Required for solana_* methods. */
  solanaAddress?: string | null;
  passkey?: { qx: string; qy: string } | null;
}): Promise<WalletConnectRequestResult> {
  const { mnemonic, address, method, params, chainId } = input;
  if (!mnemonic) {
    return handlePasskeyWalletConnectRequest(input);
  }
  if (method === 'solana_signMessage' || method === 'solana_signTransaction') {
    if (!input.solanaAddress) {
      throw new Error('Solana is not turned on in this wallet.');
    }
    const keypair = await solanaKeypairFromMnemonic(mnemonic);
    if (keypair.address !== input.solanaAddress) {
      throw new Error('Solana account mismatch. Nothing was signed.');
    }
    const sign = (bytes: Uint8Array) => signSolanaMessage(keypair, bytes);
    const value =
      method === 'solana_signMessage'
        ? signSolanaWcMessage(params[0], keypair.address, sign)
        : signSolanaWcTransaction(params[0], keypair.address, sign);
    return { kind: 'solana', value };
  }
  // Last line of defense: recompute the Yuga / BAYC guard right before the key is used.
  const verdict = await evaluateProtectedRequest({ method, params, chainId, owner: address, simulation: 'auto' });
  if (verdict) {
    assertProtectedClearance(verdict, input.clearance);
  }
  if (method !== 'eth_accounts' && method !== 'eth_requestAccounts') {
    const reviewed = await reviewDappRequest({ method, params, chainId, owner: address });
    if (reviewed.preview.shield) {
      assertShieldClearance(reviewed.preview.shield);
    }
  }
  const wallet = await connectedWallet(mnemonic, chainId);

  switch (method) {
    case 'eth_accounts':
    case 'eth_requestAccounts':
      return { kind: 'accounts', value: [address] };
    case 'wallet_revokePermissions':
      return { kind: 'switched', value: true };
    case 'personal_sign': {
      const message = pickSignMessage(params);
      const signature = await wallet.signMessage(hexToUtf8(message));
      return { kind: 'signature', value: signature };
    }
    case 'eth_sign':
      // Raw eth_sign can sign a transaction hash blind (drainer favorite). Never signed, from any site.
      throw new Error(ETH_SIGN_BLOCKED);
    case 'eth_signTypedData':
    case 'eth_signTypedData_v3':
    case 'eth_signTypedData_v4': {
      const payload = params.find((item) => typeof item === 'string' && item.trim().startsWith('{')) ?? params[1];
      const typed = parseTypedData(payload);
      const signature = await wallet.signTypedData(
        typed.domain as never,
        typed.types as never,
        typed.message,
      );
      return { kind: 'signature', value: signature };
    }
    case 'eth_signTransaction': {
      const tx = await withBufferedGas(wallet, asTransaction(params[0]));
      const signed = await wallet.signTransaction(tx);
      return { kind: 'signature', value: signed };
    }
    case 'eth_sendTransaction': {
      const tx = asTransaction(params[0]);
      logger.info('WalletConnect send', { chainId, to: tx.to });
      // dApp's own gas is kept, but never below our buffered estimate (see gas-limit.ts).
      const response = await sendWithBufferedGas(wallet, tx, DAPP_FALLBACK_GAS);
      return { kind: 'hash', value: response.hash };
    }
    case 'wallet_switchEthereumChain':
    case 'wallet_addEthereumChain': {
      const next = parseSwitchChainId(params);
      if (!next) {
        throw new Error('That chain is not supported.');
      }
      return { kind: 'switch', chainId: next };
    }
    case 'wallet_getCapabilities':
      return { kind: 'signature', value: '{}' };
    default:
      throw new Error(`Method ${method} is not supported.`);
  }
}

/** Used only when the dApp gave no gas and eth_estimateGas is unreachable (RPC down). */
export const DAPP_FALLBACK_GAS = 500_000n;

async function withBufferedGas<T extends { gasLimit?: bigint }>(
  wallet: { estimateGas: (tx: TransactionRequest) => Promise<bigint> },
  tx: T,
): Promise<T> {
  const { gasLimit: provided, ...rest } = tx;
  const gasLimit = await resolveGasLimit(() => wallet.estimateGas(rest as TransactionRequest), {
    fallback: DAPP_FALLBACK_GAS,
    provided,
  });
  return { ...tx, gasLimit };
}

function asTransaction(raw: unknown): {
  to?: string;
  data?: string;
  value?: bigint;
  gasLimit?: bigint;
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
  gasPrice?: bigint;
  nonce?: number;
} {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Transaction is missing.');
  }
  const tx = raw as Record<string, string | undefined>;
  return {
    to: tx.to ? getAddress(tx.to) : undefined,
    data: tx.data,
    value: tx.value ? BigInt(tx.value) : undefined,
    gasLimit: tx.gas ? BigInt(tx.gas) : tx.gasLimit ? BigInt(tx.gasLimit) : undefined,
    maxFeePerGas: tx.maxFeePerGas ? BigInt(tx.maxFeePerGas) : undefined,
    maxPriorityFeePerGas: tx.maxPriorityFeePerGas ? BigInt(tx.maxPriorityFeePerGas) : undefined,
    gasPrice: tx.gasPrice ? BigInt(tx.gasPrice) : undefined,
    nonce: tx.nonce ? Number(tx.nonce) : undefined,
  };
}

async function handlePasskeyWalletConnectRequest(input: {
  address: string;
  method: string;
  params: unknown[];
  chainId: ChainId;
  clearance?: string | null;
  passkey?: { qx: string; qy: string } | null;
}): Promise<WalletConnectRequestResult> {
  const { address, method, params, chainId } = input;
  if (method === 'solana_signMessage' || method === 'solana_signTransaction') {
    throw new Error('Solana needs a classic self-custody wallet with a recovery phrase.');
  }
  if (method === 'eth_sign') {
    throw new Error(ETH_SIGN_BLOCKED);
  }
  const verdict = await evaluateProtectedRequest({ method, params, chainId, owner: address, simulation: 'auto' });
  if (verdict) {
    assertProtectedClearance(verdict, input.clearance);
  }
  if (method !== 'eth_accounts' && method !== 'eth_requestAccounts') {
    const reviewed = await reviewDappRequest({ method, params, chainId, owner: address });
    if (reviewed.preview.shield) {
      assertShieldClearance(reviewed.preview.shield);
    }
  }
  switch (method) {
    case 'eth_accounts':
    case 'eth_requestAccounts':
      return { kind: 'accounts', value: [address] };
    case 'wallet_revokePermissions':
      return { kind: 'switched', value: true };
    case 'personal_sign':
    case 'eth_signTypedData':
    case 'eth_signTypedData_v3':
    case 'eth_signTypedData_v4': {
      const signature = await signSmartWalletMessage({
        store: nativePasskeyStore,
        sender: address,
        chainId,
        method,
        params,
        clearance: input.clearance,
      });
      return { kind: 'signature', value: signature };
    }
    case 'eth_sendTransaction':
    case 'eth_signTransaction': {
      const tx = asTransaction(params[0]);
      if (!tx.to) {
        throw new Error('Transaction is missing a recipient.');
      }
      const account = await nativePasskeyStore.loadAccount();
      const owner = input.passkey ?? (account?.owners[0] ? { qx: account.owners[0].publicKey.x, qy: account.owners[0].publicKey.y } : null);
      if (!owner) {
        throw new Error('Passkey owner is missing.');
      }
      const sent = await sendSmartWalletCall({
        store: nativePasskeyStore,
        sender: address,
        ownerQx: owner.qx,
        ownerQy: owner.qy,
        to: tx.to,
        value: tx.value ?? 0n,
        data: tx.data ?? '0x',
        chainId,
        clearance: input.clearance,
      });
      return { kind: method === 'eth_signTransaction' ? 'signature' : 'hash', value: sent.hash };
    }
    case 'wallet_switchEthereumChain':
    case 'wallet_addEthereumChain': {
      const next = parseSwitchChainId(params);
      if (!next) {
        throw new Error('That chain is not supported.');
      }
      return { kind: 'switch', chainId: next };
    }
    case 'wallet_getCapabilities':
      return { kind: 'signature', value: '{}' };
    default:
      throw new Error(`Method ${method} is not supported.`);
  }
}

export function recoverPersonalSignaturePreview(message: string): string {
  return hexToUtf8(message);
}
