import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { logger } from '../logger';
import { DEFAULT_APPEARANCE, normalizeAppearance, type AppearanceMode } from '../theme';
import { DEFAULT_AUTO_LOCK, normalizeAutoLock, type AutoLockMode } from './auto-lock';
import { DEFAULT_CHAIN_ID, parseChainId, type ChainId } from './chains';
import { applyCustomNetworks, normalizeCustomNetworks, type CustomNetworkRecord } from './custom-networks';
import { customTokenToConfig, normalizeCustomTokens, type CustomTokenRecord } from './custom-tokens';
import { replaceCustomTokens } from './tokens';
import { type NftItem } from './nfts';
import { normalizePolicy, pruneExpiredWindows, type ProtectedPolicy } from './protected-policy';
import {
  dekToHex,
  hexToDek,
  parseStoredVault,
  type StoredVault,
  type VaultV2Record,
} from './vault-crypto';
import { decodeDeviceKeys, encodeDeviceKeys, type DeviceKeys, type VaultV4Record } from './vault-v4';
import { parseAnyVault, type AnyVault, type GatedDekRead, type LegacyPinRecord, type VaultStore } from './vault-session';

const VAULT_KEY = 'boredefi.vault.v1';
const PIN_KEY = 'boredefi.pin.v1';
const SETTINGS_KEY = 'boredefi.settings.v1';
/** Old biometric copy of the vault key (no OS gate). Deleted on the next PIN unlock. */
const DEK_KEY = 'boredefi.vault.dek';
/** Vault v4 device key + post-quantum KEM secret. Own keychain service / Keystore alias, this device only. */
const DEVICE_KEYS_KEY = 'boredefi.vault.devicekeys.v4';
const DEVICE_KEYS_SERVICE = 'boredefi.devicekeys.v4';
/** Biometric copy of the vault key, gated by OS biometrics (Android Keystore user auth / iOS biometry). */
const BIO_DEK_KEY = 'boredefi.vault.dek.bio.v4';
const BIO_KEYCHAIN_SERVICE = 'boredefi.biometric.v4';
const SPLIT_BACKUP_VER_KEY = 'boredefi.splitbackup.ver.v1';
const NFT_REVEAL_KEY = 'boredefi.nft.revealed.v1';
const NFT_HIDDEN_KEY = 'boredefi.nft.hidden.v1';
const NFT_IMPORT_KEY = 'boredefi.nft.imported.v1';
const NFT_LAST_GOOD_PREFIX = 'boredefi.nft.lastgood.v1.';
const PROTECTED_POLICY_KEY = 'boredefi.protected.policy.v1';
const CUSTOM_NETWORKS_KEY = 'boredefi.custom.networks.v1';
const CUSTOM_TOKENS_KEY = 'boredefi.custom.tokens.v1';

const secureOptions: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

const deviceKeyOptions: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  keychainService: DEVICE_KEYS_SERVICE,
};

function bioOptions(prompt?: string): SecureStore.SecureStoreOptions {
  return {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    keychainService: BIO_KEYCHAIN_SERVICE,
    requireAuthentication: true,
    ...(prompt ? { authenticationPrompt: prompt } : {}),
  };
}

const webMemory = new Map<string, string>();

function isWebStorage(): boolean {
  return Platform.OS === 'web';
}

async function readItem(key: string): Promise<string | null> {
  if (!isWebStorage()) {
    return SecureStore.getItemAsync(key, secureOptions);
  }
  try {
    return globalThis.localStorage?.getItem(key) ?? webMemory.get(key) ?? null;
  } catch {
    return webMemory.get(key) ?? null;
  }
}

async function writeItem(key: string, value: string): Promise<void> {
  if (!isWebStorage()) {
    await SecureStore.setItemAsync(key, value, secureOptions);
    return;
  }
  webMemory.set(key, value);
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // Private-mode browsers can block localStorage. Memory still works for the tab.
  }
}

async function removeItem(key: string): Promise<void> {
  if (!isWebStorage()) {
    await SecureStore.deleteItemAsync(key, secureOptions);
    return;
  }
  webMemory.delete(key);
  try {
    globalThis.localStorage?.removeItem(key);
  } catch {
    // Ignore quota / privacy errors.
  }
}

export type PinRecord = {
  salt: string;
  hash: string;
};

export type SettingsRecord = {
  biometricsEnabled: boolean;
  /** True once the vault key is stored behind OS biometrics (requireAuthentication) for the current vault. */
  biometricGated: boolean;
  selectedChainId: ChainId;
  backupCompleted: boolean;
  autoLock: AutoLockMode;
  appearance: AppearanceMode;
  hideBalances: boolean;
  pinFailCount: number;
  pinLockUntil: number;
  /** Active account on this device. Classic vaults stay v4; passkey wallets have no recovery phrase. */
  walletKind: 'classic' | 'passkey';
};

export const defaultSettings: SettingsRecord = {
  biometricsEnabled: false,
  biometricGated: false,
  selectedChainId: DEFAULT_CHAIN_ID,
  backupCompleted: false,
  autoLock: DEFAULT_AUTO_LOCK,
  appearance: DEFAULT_APPEARANCE,
  hideBalances: false,
  pinFailCount: 0,
  pinLockUntil: 0,
  walletKind: 'classic',
};

function parseJson<T>(raw: string | null): T | null {
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    logger.error('Stored record was unreadable');
    return null;
  }
}

/** Any vault format (v1 plaintext, v2/v3 PIN-only, v4 three-lock). */
export async function loadStoredVault(): Promise<AnyVault | null> {
  return parseAnyVault(parseJson<unknown>(await readItem(VAULT_KEY)));
}

/** Only v1-v3 records (used by the legacy-format helpers). */
export async function loadLegacyStoredVault(): Promise<StoredVault | null> {
  return parseStoredVault(parseJson<unknown>(await readItem(VAULT_KEY)));
}

/** @deprecated Plaintext v1 only. Use loadStoredVault + decrypt. */
export async function loadVault(): Promise<{ version: 1; address: string; mnemonic: string } | null> {
  const vault = await loadStoredVault();
  if (!vault || vault.version !== 1) {
    return null;
  }
  return vault;
}

export async function saveEncryptedVault(vault: VaultV2Record | VaultV4Record): Promise<void> {
  await writeItem(VAULT_KEY, JSON.stringify(vault));
}

export async function saveVault(vault: StoredVault): Promise<void> {
  await writeItem(VAULT_KEY, JSON.stringify(vault));
}

export async function loadPinRecord(): Promise<PinRecord | null> {
  return parseJson<PinRecord>(await readItem(PIN_KEY));
}


const SPLIT_BACKUP_KEY = 'boredefi.splitbackup.at.v1';

export async function loadSplitBackupAt(): Promise<number | null> {
  const raw = await readItem(SPLIT_BACKUP_KEY);
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : null;
}

export async function saveSplitBackupAt(at: number, version = 2): Promise<void> {
  await writeItem(SPLIT_BACKUP_KEY, String(at));
  await writeItem(SPLIT_BACKUP_VER_KEY, String(version));
}

/** Format of the last split backup made here: 2 = current; 1 = older format (re-make it); null = none. */
export async function loadSplitBackupVersion(): Promise<number | null> {
  const at = await loadSplitBackupAt();
  if (at === null) return null;
  const raw = await readItem(SPLIT_BACKUP_VER_KEY);
  const n = raw ? Number(raw) : 1;
  return Number.isInteger(n) && n > 0 ? n : 1;
}

const BTC_SHOWN_KEY = 'boredefi.btc.lastshown.v1';

export async function loadBtcLastShown(): Promise<number | null> {
  const raw = await readItem(BTC_SHOWN_KEY);
  const n = raw === null ? NaN : Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

export async function saveBtcLastShown(index: number): Promise<void> {
  await writeItem(BTC_SHOWN_KEY, String(index));
}

export async function loadCustomNetworks(): Promise<CustomNetworkRecord[]> {
  const records = normalizeCustomNetworks(parseJson<unknown>(await readItem(CUSTOM_NETWORKS_KEY)));
  applyCustomNetworks(records);
  return records;
}

export async function saveCustomNetworks(records: CustomNetworkRecord[]): Promise<CustomNetworkRecord[]> {
  const next = normalizeCustomNetworks(records);
  await writeItem(CUSTOM_NETWORKS_KEY, JSON.stringify(next));
  applyCustomNetworks(next);
  return next;
}

export async function loadCustomTokens(): Promise<CustomTokenRecord[]> {
  const records = normalizeCustomTokens(parseJson<unknown>(await readItem(CUSTOM_TOKENS_KEY)));
  replaceCustomTokens(records.map(customTokenToConfig));
  return records;
}

export async function saveCustomTokens(records: CustomTokenRecord[]): Promise<CustomTokenRecord[]> {
  const next = normalizeCustomTokens(records);
  await writeItem(CUSTOM_TOKENS_KEY, JSON.stringify(next));
  replaceCustomTokens(next.map(customTokenToConfig));
  return next;
}

export async function loadSettings(): Promise<SettingsRecord> {
  await loadCustomNetworks();
  await loadCustomTokens();
  const stored = parseJson<Partial<SettingsRecord>>(await readItem(SETTINGS_KEY));
  if (!stored) {
    return defaultSettings;
  }
  return {
    biometricsEnabled: Boolean(stored.biometricsEnabled),
    biometricGated: Boolean(stored.biometricGated),
    selectedChainId: parseChainId(stored.selectedChainId ?? DEFAULT_CHAIN_ID) ?? DEFAULT_CHAIN_ID,
    backupCompleted: Boolean(stored.backupCompleted),
    autoLock: normalizeAutoLock(stored.autoLock),
    appearance: normalizeAppearance(stored.appearance),
    hideBalances: Boolean(stored.hideBalances),
    pinFailCount: Number.isFinite(stored.pinFailCount) ? Number(stored.pinFailCount) : 0,
    pinLockUntil: Number.isFinite(stored.pinLockUntil) ? Number(stored.pinLockUntil) : 0,
    walletKind: stored.walletKind === 'passkey' ? 'passkey' : 'classic',
  };
}

export async function saveSettings(settings: SettingsRecord): Promise<void> {
  await writeItem(SETTINGS_KEY, JSON.stringify(settings));
}

/** True when this device can hold an OS biometric-gated secret (strong biometrics enrolled). */
export function canUseGatedBiometricStore(): boolean {
  if (isWebStorage()) {
    return false;
  }
  try {
    return SecureStore.canUseBiometricAuthentication();
  } catch {
    return false;
  }
}

/**
 * Save the vault key behind OS biometrics (requireAuthentication). Android shows the system biometric prompt
 * here; iOS creates the item silently and asks on every read. Throws if cancelled or unavailable.
 */
export async function saveBiometricDek(dek: Uint8Array, prompt = 'Turn on biometric unlock'): Promise<void> {
  if (isWebStorage()) {
    return;
  }
  // iOS asks for biometrics when *updating* a gated item, so delete first and create fresh.
  await SecureStore.deleteItemAsync(BIO_DEK_KEY, bioOptions()).catch(() => undefined);
  await SecureStore.setItemAsync(BIO_DEK_KEY, dekToHex(dek), bioOptions(prompt));
  await clearLegacyBiometricDek();
}

/** Read the gated vault key. The OS shows the biometric prompt; app code cannot skip it. */
export async function loadBiometricDek(prompt = 'Unlock BoreDefi Wallet'): Promise<GatedDekRead> {
  if (isWebStorage()) {
    return { status: 'missing' };
  }
  let hex: string | null;
  try {
    hex = await SecureStore.getItemAsync(BIO_DEK_KEY, bioOptions(prompt));
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/invalidat|no biometrics|not enrolled|no hardware|unsupported|permanently/i.test(message)) {
      return { status: 'missing' };
    }
    return { status: 'cancelled' };
  }
  const dek = hex ? hexToDek(hex) : null;
  return dek ? { status: 'ok', dek } : { status: 'missing' };
}

export async function clearBiometricDek(): Promise<void> {
  if (isWebStorage()) {
    return;
  }
  await SecureStore.deleteItemAsync(BIO_DEK_KEY, bioOptions()).catch(() => undefined);
  await clearLegacyBiometricDek();
}

export async function clearLegacyBiometricDek(): Promise<void> {
  await removeItem(DEK_KEY).catch(() => undefined);
}

export async function loadDeviceKeys(): Promise<DeviceKeys | null> {
  if (isWebStorage()) {
    return decodeDeviceKeys(await readItem(DEVICE_KEYS_KEY));
  }
  try {
    return decodeDeviceKeys(await SecureStore.getItemAsync(DEVICE_KEYS_KEY, deviceKeyOptions));
  } catch {
    return null;
  }
}

export async function saveDeviceKeys(keys: DeviceKeys): Promise<void> {
  if (isWebStorage()) {
    await writeItem(DEVICE_KEYS_KEY, encodeDeviceKeys(keys));
    return;
  }
  await SecureStore.setItemAsync(DEVICE_KEYS_KEY, encodeDeviceKeys(keys), deviceKeyOptions);
}

async function clearDeviceKeys(): Promise<void> {
  if (isWebStorage()) {
    await removeItem(DEVICE_KEYS_KEY);
    return;
  }
  await SecureStore.deleteItemAsync(DEVICE_KEYS_KEY, deviceKeyOptions).catch(() => undefined);
}

export async function clearLegacyPinRecord(): Promise<void> {
  await removeItem(PIN_KEY).catch(() => undefined);
}

/** The storage the vault lifecycle (vault-session.ts) runs on in the app. */
export const secureVaultStore: VaultStore = {
  loadVaultRaw: async () => parseJson<unknown>(await readItem(VAULT_KEY)),
  saveVaultRaw: (vault) => writeItem(VAULT_KEY, JSON.stringify(vault)),
  loadDeviceKeys,
  saveDeviceKeys,
  loadLegacyPinRecord: async () => parseJson<LegacyPinRecord>(await readItem(PIN_KEY)),
  clearLegacyPinRecord,
  clearLegacyBiometricDek,
  loadGatedDek: loadBiometricDek,
  clearGatedDek: async () => {
    if (!isWebStorage()) await SecureStore.deleteItemAsync(BIO_DEK_KEY, bioOptions()).catch(() => undefined);
  },
};

export async function hasPersistedWallet(): Promise<boolean> {
  const vault = await loadStoredVault();
  if (vault) {
    // A v1 plaintext vault can only be unlocked with its old PIN record; v2+ prove the PIN by decrypting.
    return vault.version === 1 ? Boolean(await loadPinRecord()) : true;
  }
  const { hasPasskeyAccount } = await import('./passkey/native-store');
  return hasPasskeyAccount();
}

export async function loadRevealedNfts(): Promise<string[]> {
  const stored = parseJson<string[]>(await readItem(NFT_REVEAL_KEY));
  return Array.isArray(stored) ? stored.filter((item) => typeof item === 'string') : [];
}

export async function saveRevealedNfts(keys: string[]): Promise<void> {
  await writeItem(NFT_REVEAL_KEY, JSON.stringify([...new Set(keys)]));
}

export async function loadHiddenNfts(): Promise<string[]> {
  const stored = parseJson<string[]>(await readItem(NFT_HIDDEN_KEY));
  return Array.isArray(stored) ? stored.filter((item) => typeof item === 'string') : [];
}

export async function saveHiddenNfts(keys: string[]): Promise<void> {
  await writeItem(NFT_HIDDEN_KEY, JSON.stringify([...new Set(keys)]));
}

export async function loadImportedNfts(): Promise<NftItem[]> {
  const stored = parseJson<NftItem[]>(await readItem(NFT_IMPORT_KEY));
  return Array.isArray(stored) ? stored : [];
}

export async function saveImportedNfts(items: NftItem[]): Promise<void> {
  await writeItem(NFT_IMPORT_KEY, JSON.stringify(items));
}

export async function loadProtectedPolicy(): Promise<ProtectedPolicy> {
  return pruneExpiredWindows(normalizePolicy(parseJson<unknown>(await readItem(PROTECTED_POLICY_KEY))));
}

export async function saveProtectedPolicy(policy: ProtectedPolicy): Promise<void> {
  await writeItem(PROTECTED_POLICY_KEY, JSON.stringify(normalizePolicy(policy)));
}

export async function clearAllWalletData(): Promise<void> {
  await Promise.all([
    removeItem(VAULT_KEY),
    removeItem(PIN_KEY),
    removeItem(SETTINGS_KEY),
    removeItem(DEK_KEY),
    clearBiometricDek(),
    clearDeviceKeys(),
    removeItem(SPLIT_BACKUP_KEY),
    removeItem(SPLIT_BACKUP_VER_KEY),
    removeItem(NFT_REVEAL_KEY),
    removeItem(NFT_HIDDEN_KEY),
    removeItem(NFT_IMPORT_KEY),
    removeItem(PROTECTED_POLICY_KEY),
    removeItem(CUSTOM_NETWORKS_KEY),
    removeItem(CUSTOM_TOKENS_KEY),
  ]);
  applyCustomNetworks([]);
  replaceCustomTokens([]);
  const { nativePasskeyStore } = await import('./passkey/native-store');
  await nativePasskeyStore.clear();
  logger.info('Local wallet data cleared');
}

/** Last NFT list that loaded for one wallet + network; shown when the catalog is briefly unreachable. */
function nftLastGoodKey(owner: string, chainId: number): string {
  return `${NFT_LAST_GOOD_PREFIX}${chainId}.${owner.toLowerCase()}`;
}

export async function loadLastGoodNfts(owner: string, chainId: number): Promise<NftItem[] | null> {
  try {
    const stored = parseJson<NftItem[]>(await readItem(nftLastGoodKey(owner, chainId)));
    return Array.isArray(stored) ? stored : null;
  } catch {
    return null;
  }
}

export async function saveLastGoodNfts(owner: string, chainId: number, items: NftItem[]): Promise<void> {
  try {
    await writeItem(nftLastGoodKey(owner, chainId), JSON.stringify(items));
  } catch {
    // Cache only; never block the NFT tab.
  }
}

/** Addresses this wallet has sent to (and its own), for the address-poisoning guard. Small list, newest first. */
const KNOWN_ADDR_PREFIX = 'boredefi.known.addresses.v1.';
const KNOWN_ADDR_MAX = 25;
/** 'evm' (case-insensitive hex) or a non-EVM chain family key (case-sensitive). */
export type AddressBookKind = string;

export async function loadKnownAddresses(kind: AddressBookKind): Promise<string[]> {
  try {
    const stored = parseJson<string[]>(await readItem(`${KNOWN_ADDR_PREFIX}${kind}`));
    return Array.isArray(stored) ? stored.filter((a) => typeof a === 'string') : [];
  } catch {
    return [];
  }
}

export async function rememberKnownAddresses(kind: AddressBookKind, addresses: (string | null | undefined)[]): Promise<void> {
  try {
    const current = await loadKnownAddresses(kind);
    const norm = (a: string) => (kind === 'evm' ? a.toLowerCase() : a);
    const merged: string[] = [];
    for (const a of [...addresses, ...current]) {
      if (a && !merged.some((m) => norm(m) === norm(a))) merged.push(a);
    }
    await writeItem(`${KNOWN_ADDR_PREFIX}${kind}`, JSON.stringify(merged.slice(0, KNOWN_ADDR_MAX)));
  } catch {
    // Guard data only; never block a send.
  }
}
