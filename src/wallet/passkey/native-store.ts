import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { parsePasskeyAccount } from './account';
import type { PasskeyAccountRecord, PasskeyStore } from './types';

const ACCOUNT_KEY = 'boredefi.passkey.account.v1';
const KEY_PREFIX = 'boredefi.passkey.p256.v1.';
const WRAP_PREFIX = 'boredefi.passkey.pinwrap.v1.';
const KEYCHAIN_SERVICE = 'boredefi.passkey.v1';

const gatedOptions = (prompt?: string): SecureStore.SecureStoreOptions => ({
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  keychainService: KEYCHAIN_SERVICE,
  requireAuthentication: true,
  ...(prompt ? { authenticationPrompt: prompt } : {}),
});

const plainOptions: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  keychainService: KEYCHAIN_SERVICE,
};

const webMemory = new Map<string, string>();

async function readPlain(key: string): Promise<string | null> {
  if (Platform.OS === 'web') {
    try {
      return globalThis.localStorage?.getItem(key) ?? webMemory.get(key) ?? null;
    } catch {
      return webMemory.get(key) ?? null;
    }
  }
  return SecureStore.getItemAsync(key, plainOptions);
}

async function writePlain(key: string, value: string): Promise<void> {
  if (Platform.OS === 'web') {
    webMemory.set(key, value);
    try {
      globalThis.localStorage?.setItem(key, value);
    } catch {
      // Private-mode browsers can block localStorage.
    }
    return;
  }
  await SecureStore.setItemAsync(key, value, plainOptions);
}

async function removePlain(key: string): Promise<void> {
  if (Platform.OS === 'web') {
    webMemory.delete(key);
    try {
      globalThis.localStorage?.removeItem(key);
    } catch {
      // Ignore.
    }
    return;
  }
  await SecureStore.deleteItemAsync(key, plainOptions).catch(() => undefined);
}

function keyId(credentialId: string): string {
  return credentialId.replace(/^0x/, '').slice(0, 32);
}

export const nativePasskeyStore: PasskeyStore = {
  async loadAccount() {
    const raw = await readPlain(ACCOUNT_KEY);
    if (!raw) {
      return null;
    }
    try {
      return parsePasskeyAccount(JSON.parse(raw));
    } catch {
      return null;
    }
  },
  async saveAccount(record: PasskeyAccountRecord) {
    await writePlain(ACCOUNT_KEY, JSON.stringify(record));
  },
  async saveDevicePrivateKey(credentialId, privateKeyHex, prompt) {
    if (Platform.OS === 'web') {
      await writePlain(`${KEY_PREFIX}${keyId(credentialId)}`, privateKeyHex);
      return;
    }
    const key = `${KEY_PREFIX}${keyId(credentialId)}`;
    await SecureStore.deleteItemAsync(key, gatedOptions()).catch(() => undefined);
    await SecureStore.setItemAsync(key, privateKeyHex, gatedOptions(prompt));
  },
  async loadDevicePrivateKey(credentialId, prompt) {
    const key = `${KEY_PREFIX}${keyId(credentialId)}`;
    if (Platform.OS === 'web') {
      return readPlain(key);
    }
    try {
      return (await SecureStore.getItemAsync(key, gatedOptions(prompt))) ?? null;
    } catch {
      return null;
    }
  },
  async savePinWrappedKey(credentialId, wrapped) {
    await writePlain(`${WRAP_PREFIX}${keyId(credentialId)}`, wrapped);
  },
  async loadPinWrappedKey(credentialId) {
    return readPlain(`${WRAP_PREFIX}${keyId(credentialId)}`);
  },
  async clear() {
    const account = await nativePasskeyStore.loadAccount();
    if (account) {
      for (const owner of account.owners) {
        const id = keyId(owner.credentialId);
        await SecureStore.deleteItemAsync(`${KEY_PREFIX}${id}`, gatedOptions()).catch(() => undefined);
        await removePlain(`${KEY_PREFIX}${id}`);
        await removePlain(`${WRAP_PREFIX}${id}`);
      }
    }
    await removePlain(ACCOUNT_KEY);
  },
};

export async function hasPasskeyAccount(): Promise<boolean> {
  return Boolean(await nativePasskeyStore.loadAccount());
}
