import { randomBytes } from '@noble/hashes/utils';

import { deriveCounterfactualAccount } from '../smart-account/derive';
import { readAaConfig } from './config';
import { credentialIdFromPublicKey, generateP256Keypair, publicKeyFromPrivate, sha256Bytes, signP256, verifyP256 } from './p256';
import { unwrapPrivateKeyWithPin, wrapPrivateKeyWithPin } from './pin-wrap';
import type { PasskeyAccountRecord, PasskeyAssertion, PasskeyOwner, PasskeyStore } from './types';
import { createWebAuthnPasskey, getWebAuthnAssertion, webAuthnAvailable } from './webauthn';

export type PasskeyCreateInput = {
  store: PasskeyStore;
  userName?: string;
  prompt?: string;
  /** Prefer platform WebAuthn when the runtime exposes it (web, or a future native bridge). */
  preferWebAuthn?: boolean;
  /** PIN wrap used when biometrics cannot gate the device key. */
  pin?: string;
  now?: number;
};

export type PasskeyAuthInput = {
  store: PasskeyStore;
  challenge: Uint8Array;
  prompt?: string;
  pin?: string;
  ownerIndex?: number;
};

function randomChallenge(): Uint8Array {
  return randomBytes(32);
}

async function createDeviceOwner(
  store: PasskeyStore,
  prompt: string,
  pin: string | undefined,
  label: string,
  now: number,
): Promise<{ owner: PasskeyOwner; privateKeyHex: string }> {
  const keys = generateP256Keypair();
  const credentialId = credentialIdFromPublicKey(keys.publicKey);
  try {
    await store.saveDevicePrivateKey(credentialId, keys.privateKeyHex, prompt);
  } catch (error) {
    if (!pin) {
      throw new Error(
        error instanceof Error && error.message
          ? error.message
          : 'Biometrics or a PIN is required to protect this passkey on this device.',
      );
    }
  }
  if (pin) {
    await store.savePinWrappedKey(credentialId, await wrapPrivateKeyWithPin(keys.privateKeyHex, pin));
  }
  return {
    privateKeyHex: keys.privateKeyHex,
    owner: {
      credentialId,
      publicKey: keys.publicKey,
      kind: 'device-p256',
      label,
      createdAt: now,
    },
  };
}

async function createWebAuthnOwner(userName: string, now: number): Promise<PasskeyOwner> {
  const created = await createWebAuthnPasskey({
    userName,
    challenge: randomChallenge(),
  });
  return {
    credentialId: created.credentialId,
    publicKey: created.publicKey,
    kind: 'webauthn',
    label: 'Passkey',
    createdAt: now,
  };
}

function recordFromOwner(owner: PasskeyOwner, now: number): PasskeyAccountRecord {
  const config = readAaConfig();
  const derived = deriveCounterfactualAccount(owner.publicKey.uncompressedHex, { factory: config.factory });
  return {
    version: 1,
    rpId: config.rpId,
    owners: [owner],
    address: derived.address,
    factory: derived.factory,
    salt: derived.salt,
    deployed: null,
    createdAt: now,
  };
}

/**
 * Create a Passkey Smart Wallet. Tries WebAuthn when the runtime supports it and RP
 * verification can succeed; otherwise creates a hardware-backed device P-256 key
 * gated by OS biometrics (SecureStore requireAuthentication) so a sideloaded APK
 * can still complete the full UX.
 */
export async function createPasskeyAccount(input: PasskeyCreateInput): Promise<PasskeyAccountRecord> {
  const now = input.now ?? Date.now();
  const prompt = input.prompt ?? 'Create BoreDefi passkey';
  const userName = input.userName ?? 'BoreDefi';
  const preferWebAuthn = input.preferWebAuthn ?? true;

  let owner: PasskeyOwner;
  if (preferWebAuthn && webAuthnAvailable()) {
    try {
      owner = await createWebAuthnOwner(userName, now);
    } catch {
      owner = (await createDeviceOwner(input.store, prompt, input.pin, 'Device passkey', now)).owner;
    }
  } else {
    owner = (await createDeviceOwner(input.store, prompt, input.pin, 'Device passkey', now)).owner;
  }

  const record = recordFromOwner(owner, now);
  await input.store.saveAccount(record);
  return record;
}

export async function addBackupPasskey(input: PasskeyCreateInput): Promise<PasskeyAccountRecord> {
  const current = await input.store.loadAccount();
  if (!current) {
    throw new Error('No Passkey Smart Wallet on this device.');
  }
  const now = input.now ?? Date.now();
  const prompt = input.prompt ?? 'Add a backup BoreDefi passkey';
  let owner: PasskeyOwner;
  if ((input.preferWebAuthn ?? true) && webAuthnAvailable()) {
    try {
      owner = await createWebAuthnOwner(input.userName ?? 'BoreDefi backup', now);
      owner = { ...owner, label: 'Backup passkey' };
    } catch {
      owner = (await createDeviceOwner(input.store, prompt, input.pin, 'Backup device key', now)).owner;
    }
  } else {
    owner = (await createDeviceOwner(input.store, prompt, input.pin, 'Backup device key', now)).owner;
  }
  if (current.owners.some((item) => item.credentialId === owner.credentialId)) {
    throw new Error('That passkey is already on this wallet.');
  }
  const next = { ...current, owners: [...current.owners, owner] };
  await input.store.saveAccount(next);
  return next;
}

async function loadDevicePrivateKey(store: PasskeyStore, owner: PasskeyOwner, prompt: string, pin?: string): Promise<string> {
  const gated = await store.loadDevicePrivateKey(owner.credentialId, prompt);
  if (gated) {
    return gated;
  }
  if (pin) {
    const wrapped = await store.loadPinWrappedKey(owner.credentialId);
    if (wrapped) {
      const opened = await unwrapPrivateKeyWithPin(wrapped, pin);
      if (opened) {
        return opened;
      }
    }
  }
  throw new Error('Passkey authentication was cancelled or the device key is unavailable.');
}

export async function authenticatePasskey(input: PasskeyAuthInput): Promise<PasskeyAssertion> {
  const account = await input.store.loadAccount();
  if (!account || account.owners.length === 0) {
    throw new Error('No Passkey Smart Wallet on this device.');
  }
  const ownerIndex = input.ownerIndex ?? 0;
  const owner = account.owners[ownerIndex];
  if (!owner) {
    throw new Error('That passkey owner is not on this wallet.');
  }
  const prompt = input.prompt ?? 'Confirm with your BoreDefi passkey';

  if (owner.kind === 'webauthn' && webAuthnAvailable()) {
    const assertion = await getWebAuthnAssertion({
      rpId: account.rpId,
      credentialId: owner.credentialId,
      challenge: input.challenge,
    });
    return {
      kind: 'webauthn',
      credentialId: assertion.credentialId,
      ownerIndex,
      signature: assertion.signature,
      authenticatorData: assertion.authenticatorData,
      clientDataJSON: assertion.clientDataJSON,
    };
  }

  const privateKeyHex = await loadDevicePrivateKey(input.store, owner, prompt, input.pin);
  const digest = input.challenge.length === 32 ? input.challenge : sha256Bytes(input.challenge);
  const signature = signP256(digest, privateKeyHex);
  const publicKey = publicKeyFromPrivate(privateKeyHex);
  if (!verifyP256(digest, signature, publicKey)) {
    throw new Error('Passkey signature failed to verify.');
  }
  if (publicKey.uncompressedHex !== owner.publicKey.uncompressedHex) {
    throw new Error('Passkey public key mismatch. Nothing was signed.');
  }
  return {
    kind: 'device-p256',
    credentialId: owner.credentialId,
    ownerIndex,
    signature,
    authenticatorData: null,
    clientDataJSON: null,
  };
}

export function parsePasskeyAccount(raw: unknown): PasskeyAccountRecord | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const value = raw as Partial<PasskeyAccountRecord>;
  if (value.version !== 1 || typeof value.address !== 'string' || !Array.isArray(value.owners) || value.owners.length === 0) {
    return null;
  }
  return value as PasskeyAccountRecord;
}
