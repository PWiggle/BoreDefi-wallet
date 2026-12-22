import type { P256PublicKey } from './p256';

export type PasskeyKind = 'webauthn' | 'device-p256';

export type PasskeyOwner = {
  credentialId: string;
  publicKey: P256PublicKey;
  kind: PasskeyKind;
  label: string;
  createdAt: number;
};

export type PasskeyAccountRecord = {
  version: 1;
  rpId: string;
  owners: PasskeyOwner[];
  /** Counterfactual ERC-4337 address derived from owners[0]. */
  address: string;
  factory: string;
  salt: string;
  /** Last observed deployment: null = unknown / unchecked. */
  deployed: boolean | null;
  createdAt: number;
};

export type PasskeyAssertion = {
  kind: PasskeyKind;
  credentialId: string;
  ownerIndex: number;
  signature: string;
  authenticatorData: string | null;
  clientDataJSON: string | null;
};

export type PasskeyStore = {
  loadAccount(): Promise<PasskeyAccountRecord | null>;
  saveAccount(record: PasskeyAccountRecord): Promise<void>;
  saveDevicePrivateKey(credentialId: string, privateKeyHex: string, prompt: string): Promise<void>;
  loadDevicePrivateKey(credentialId: string, prompt: string): Promise<string | null>;
  savePinWrappedKey(credentialId: string, wrapped: string): Promise<void>;
  loadPinWrappedKey(credentialId: string): Promise<string | null>;
  clear(): Promise<void>;
};
