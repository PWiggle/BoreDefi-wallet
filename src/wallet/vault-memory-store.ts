import type { DeviceKeys } from './vault-v4';
import type { GatedDekRead, LegacyPinRecord, VaultStore } from './vault-session';

/** In-memory VaultStore for unit tests and the proof screen. Never used for a real wallet. */
export type MemoryVaultStore = VaultStore & {
  vault: unknown;
  deviceKeys: DeviceKeys | null;
  pinRecord: LegacyPinRecord | null;
  legacyBioDek: Uint8Array | null;
  gatedDek: Uint8Array | null;
  gatedRead: 'ok' | 'cancelled';
  /** Fail the next N vault writes (tests the "never end up unopenable" rollback). */
  failWrites: number;
};

export function memoryVaultStore(): MemoryVaultStore {
  const s: MemoryVaultStore = {
    vault: null,
    deviceKeys: null,
    pinRecord: null,
    legacyBioDek: null,
    gatedDek: null,
    gatedRead: 'ok',
    failWrites: 0,
    loadVaultRaw: async () => (s.vault ? JSON.parse(JSON.stringify(s.vault)) : null),
    saveVaultRaw: async (v) => {
      if (s.failWrites > 0) {
        s.failWrites -= 1;
        s.vault = { broken: true };
        throw new Error('simulated write failure');
      }
      s.vault = JSON.parse(JSON.stringify(v));
    },
    loadDeviceKeys: async () => (s.deviceKeys ? { deviceKey: s.deviceKeys.deviceKey.slice(), kemSecretKey: s.deviceKeys.kemSecretKey.slice() } : null),
    saveDeviceKeys: async (k) => {
      s.deviceKeys = { deviceKey: k.deviceKey.slice(), kemSecretKey: k.kemSecretKey.slice() };
    },
    loadLegacyPinRecord: async () => s.pinRecord,
    clearLegacyPinRecord: async () => {
      s.pinRecord = null;
    },
    clearLegacyBiometricDek: async () => {
      s.legacyBioDek = null;
    },
    loadGatedDek: async (): Promise<GatedDekRead> => {
      if (s.gatedRead === 'cancelled') return { status: 'cancelled' };
      return s.gatedDek ? { status: 'ok', dek: s.gatedDek.slice() } : { status: 'missing' };
    },
    clearGatedDek: async () => {
      s.gatedDek = null;
    },
  };
  return s;
}
