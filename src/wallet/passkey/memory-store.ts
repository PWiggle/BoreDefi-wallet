import type { PasskeyAccountRecord, PasskeyStore } from './types';

/** In-memory store for unit tests. Never used as the on-device vault. */
export function createMemoryPasskeyStore(): PasskeyStore & {
  account: PasskeyAccountRecord | null;
  keys: Map<string, string>;
  wrapped: Map<string, string>;
} {
  const state = {
    account: null as PasskeyAccountRecord | null,
    keys: new Map<string, string>(),
    wrapped: new Map<string, string>(),
  };
  return {
    get account() {
      return state.account;
    },
    keys: state.keys,
    wrapped: state.wrapped,
    async loadAccount() {
      return state.account;
    },
    async saveAccount(record) {
      state.account = record;
    },
    async saveDevicePrivateKey(credentialId, privateKeyHex) {
      state.keys.set(credentialId, privateKeyHex);
    },
    async loadDevicePrivateKey(credentialId) {
      return state.keys.get(credentialId) ?? null;
    },
    async savePinWrappedKey(credentialId, wrapped) {
      state.wrapped.set(credentialId, wrapped);
    },
    async loadPinWrappedKey(credentialId) {
      return state.wrapped.get(credentialId) ?? null;
    },
    async clear() {
      state.account = null;
      state.keys.clear();
      state.wrapped.clear();
    },
  };
}
