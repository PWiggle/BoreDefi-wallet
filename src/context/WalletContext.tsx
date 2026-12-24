import { createSplitBackupV2, type HolderInput } from '../wallet/split-backup';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState, Platform } from 'react-native';

import { logger } from '../logger';
import type { AppearanceMode } from '../theme';
import { autoLockMs, type AutoLockMode } from '../wallet/auto-lock';
import { authenticateBiometrics, biometricAvailability } from '../wallet/biometrics';
import { DEFAULT_CHAIN_ID, getChain, tryGetChain, type ChainConfig, type ChainId } from '../wallet/chains';
import {
  addCustomNetwork,
  removeCustomNetwork,
  validateCustomNetworkInput,
  verifyRpcChainId,
  type CustomNetworkInput,
  type CustomNetworkRecord,
} from '../wallet/custom-networks';
import {
  addCustomToken,
  readErc20Metadata,
  removeCustomToken,
  type CustomTokenRecord,
} from '../wallet/custom-tokens';
import { builtinTokensForChain } from '../wallet/tokens';
import { readWithFallback, resetRpcProviders } from '../wallet/rpc';
import { deriveAddress, generateMnemonic, isValidMnemonic, normalizeMnemonic, walletFromMnemonic } from '../wallet/mnemonic';
import { addBackupPasskey, authenticatePasskey, createPasskeyAccount } from '../wallet/passkey/account';
import { nativePasskeyStore } from '../wallet/passkey/native-store';
import type { PasskeyAccountRecord } from '../wallet/passkey/types';
import { classicMnemonic, type WalletKind, type WalletSession } from '../wallet/session-kind';
import { isAccountDeployed } from '../wallet/smart-account/send';
import { clearedPinLockState, isValidPin, nextPinLockState, remainingLockMs } from '../wallet/pin';
import { createPromptGuard, withBiometricPrompt } from '../wallet/prompt-guard';
import {
  clearAllWalletData,
  clearBiometricDek,
  defaultSettings,
  hasPersistedWallet,
  loadCustomNetworks,
  loadCustomTokens,
  loadSettings,
  saveCustomNetworks,
  saveCustomTokens,
  saveSplitBackupAt,
  saveBiometricDek,
  saveSettings,
  secureVaultStore,
  type SettingsRecord,
} from '../wallet/storage';
import { SOLANA_ENABLED } from '../wallet/solana/config';
import { clearSolanaKeyCache, deriveSolanaAddress } from '../wallet/solana/derive';
import {
  changePinCore,
  createVault,
  unlockWithBiometricsCore,
  unlockWithPinCore,
  type BiometricResult,
  type UnlockResult,
} from '../wallet/vault-session';

/** Biometric unlock outcome for the unlock screen. */
export type BiometricUnlockResult = 'ok' | 'cancelled' | 'unavailable' | 'needs-pin';

/** Shown when a v4 vault exists but this phone's secure keys are gone (OS keystore reset, restored backup). */
export const DEVICE_KEYS_MISSING_MESSAGE =
  "This phone's secure storage no longer has the keys for this wallet, so it cannot be opened here. Restore it with your recovery phrase or split backup (Settings > Reset, then Import).";

const store = secureVaultStore;

export type Phase =
  | 'booting'
  | 'welcome'
  | 'backup'
  | 'verify'
  | 'import'
  | 'set-pin'
  | 'locked'
  | 'unlocked';

type PendingWallet = {
  mnemonic: string;
  address: string;
  imported: boolean;
};

type Session = WalletSession;

type WalletContextValue = {
  phase: Phase;
  pending: PendingWallet | null;
  session: Session | null;
  settings: SettingsRecord;
  address: string | null;
  /** Solana address from the same recovery phrase (m/44'/501'/0'/0'). Null when Solana is switched off or still deriving. */
  solanaAddress: string | null;
  selectedChain: ChainConfig;
  customNetworks: CustomNetworkRecord[];
  customTokens: CustomTokenRecord[];
  biometricsReady: boolean;
  pinBackoffMs: number;
  walletKind: WalletKind | null;
  passkeyAccount: PasskeyAccountRecord | null;
  startCreate: () => Promise<void>;
  startClassicChoice: () => void;
  startPasskeyCreate: (pin?: string) => Promise<void>;
  startImport: () => void;
  cancelOnboarding: () => void;
  confirmBackupViewed: () => void;
  completeVerification: () => void;
  importMnemonic: (phrase: string) => Promise<void>;
  finalizeSetup: (pin: string, enableBiometrics: boolean) => Promise<void>;
  unlockWithPin: (pin: string) => Promise<boolean>;
  unlockWithBiometrics: () => Promise<BiometricUnlockResult>;
  lock: () => void;
  setSelectedChain: (chainId: ChainId) => Promise<void>;
  saveCustomNetwork: (input: CustomNetworkInput, editingId?: number) => Promise<void>;
  deleteCustomNetwork: (chainId: number) => Promise<void>;
  importCustomToken: (chainId: number, address: string) => Promise<CustomTokenRecord>;
  deleteCustomToken: (chainId: number, address: string) => Promise<void>;
  setBiometricsEnabled: (enabled: boolean) => Promise<void>;
  setAutoLock: (mode: AutoLockMode) => Promise<void>;
  setAppearance: (mode: AppearanceMode) => Promise<void>;
  setHideBalances: (hidden: boolean) => Promise<void>;
  changePin: (oldPin: string, newPin: string) => Promise<boolean>;
  /** Split backup: needs the PIN. Returns share files + signed backup as JSON strings, or null on a wrong PIN. Never returns the phrase. */
  createSplitBackupFiles: (pin: string, holders: HolderInput[]) => Promise<{ backup: string; shares: string[] } | null>;
  revealMnemonic: (pin: string) => Promise<string | null>;
  revealWithBiometrics: () => Promise<string | null>;
  resetWallet: (pin: string) => Promise<boolean>;
  /**
   * Fresh re-authentication right at signing time, even when the wallet is already unlocked.
   * With a PIN it verifies the PIN (lockout rules apply); without one it asks for biometrics.
   */
  reauthenticate: (input: { pin?: string; reason: string }) => Promise<boolean>;
  unlockWithPasskey: (pin?: string) => Promise<boolean>;
  addPasskeyBackup: () => Promise<void>;
  refreshPasskeyDeployment: () => Promise<boolean | null>;
  switchToClassicWallet: () => Promise<void>;
  switchToPasskeyWallet: () => Promise<void>;
};

const WalletContext = createContext<WalletContextValue | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>('booting');
  const [pending, setPending] = useState<PendingWallet | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [settings, setSettings] = useState<SettingsRecord>(defaultSettings);
  const [biometricsReady, setBiometricsReady] = useState(false);
  const [pinBackoffMs, setPinBackoffMs] = useState(0);
  const [solanaAddress, setSolanaAddress] = useState<string | null>(null);
  const [passkeyAccount, setPasskeyAccount] = useState<PasskeyAccountRecord | null>(null);
  const [walletKind, setWalletKind] = useState<WalletKind | null>(null);
  const [customNetworks, setCustomNetworks] = useState<CustomNetworkRecord[]>([]);
  const [customTokens, setCustomTokens] = useState<CustomTokenRecord[]>([]);
  const settingsRef = useRef(settings);
  const hiddenAtRef = useRef<number | null>(null);
  const lockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const promptGuardRef = useRef(createPromptGuard());

  settingsRef.current = settings;

  const persistSettings = useCallback(async (next: SettingsRecord) => {
    settingsRef.current = next;
    setSettings(next);
    await saveSettings(next);
  }, []);

  const patchSettings = useCallback(
    async (patch: Partial<SettingsRecord>) => {
      await persistSettings({ ...settingsRef.current, ...patch });
    },
    [persistSettings],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [exists, storedSettings, bio, passkey, networks, tokens] = await Promise.all([
          hasPersistedWallet(),
          loadSettings(),
          biometricAvailability(),
          nativePasskeyStore.loadAccount(),
          loadCustomNetworks(),
          loadCustomTokens(),
        ]);
        if (cancelled) {
          return;
        }
        setCustomNetworks(networks);
        setCustomTokens(tokens);
        setSettings(storedSettings);
        settingsRef.current = storedSettings;
        setPasskeyAccount(passkey);
        setWalletKind(exists ? (passkey && storedSettings.walletKind === 'passkey' ? 'passkey' : 'classic') : null);
        setPinBackoffMs(remainingLockMs(storedSettings.pinLockUntil));
        setBiometricsReady(bio.hardware && bio.enrolled);
        setPhase(exists ? 'locked' : 'welcome');
      } catch (error) {
        logger.error('Wallet boot failed', {
          message: error instanceof Error ? error.message : 'unknown',
        });
        if (!cancelled) {
          setPhase('welcome');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (pinBackoffMs <= 0) {
      return;
    }
    const timer = setInterval(() => {
      setPinBackoffMs(remainingLockMs(settingsRef.current.pinLockUntil));
    }, 250);
    return () => clearInterval(timer);
  }, [pinBackoffMs]);

  const sessionMnemonic = session?.mnemonic ?? null;
  useEffect(() => {
    if (!SOLANA_ENABLED || !sessionMnemonic) {
      setSolanaAddress(null);
      return;
    }
    let live = true;
    deriveSolanaAddress(sessionMnemonic)
      .then((next) => live && setSolanaAddress(next))
      .catch((error) => {
        logger.error('Solana address derivation failed', { message: error instanceof Error ? error.message : 'unknown' });
        if (live) setSolanaAddress(null);
      });
    return () => {
      live = false;
    };
  }, [sessionMnemonic]);

  const lock = useCallback(() => {
    clearSolanaKeyCache();
    setSession(null);
    setPhase((current) => (current === 'unlocked' ? 'locked' : current));
  }, []);

  const clearLockTimer = useCallback(() => {
    if (lockTimerRef.current) {
      clearTimeout(lockTimerRef.current);
      lockTimerRef.current = null;
    }
  }, []);

  const handleAppHidden = useCallback(() => {
    if (promptGuardRef.current.isSuppressed()) {
      // A biometric sheet makes the OS report the app as inactive. Not a real background.
      return;
    }
    const delay = autoLockMs(settingsRef.current.autoLock);
    hiddenAtRef.current = Date.now();
    clearLockTimer();
    if (delay === 0) {
      lock();
      return;
    }
    lockTimerRef.current = setTimeout(() => {
      lock();
    }, delay);
  }, [clearLockTimer, lock]);

  const handleAppVisible = useCallback(() => {
    if (promptGuardRef.current.isSuppressed()) {
      return;
    }
    const delay = autoLockMs(settingsRef.current.autoLock);
    const hiddenAt = hiddenAtRef.current;
    hiddenAtRef.current = null;
    clearLockTimer();
    if (hiddenAt !== null && Date.now() - hiddenAt >= delay) {
      lock();
    }
  }, [clearLockTimer, lock]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        handleAppVisible();
      } else {
        handleAppHidden();
      }
    });
    return () => sub.remove();
  }, [handleAppHidden, handleAppVisible]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') {
      return;
    }
    const onVisibility = () => {
      if (document.hidden) {
        handleAppHidden();
      } else {
        handleAppVisible();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [handleAppHidden, handleAppVisible]);

  const startCreate = useCallback(async () => {
    const mnemonic = generateMnemonic(12);
    const address = await deriveAddress(mnemonic);
    setPending({
      mnemonic,
      address,
      imported: false,
    });
    setPhase('backup');
  }, []);

  const startClassicChoice = useCallback(() => {
    setPending(null);
    setPhase('welcome');
  }, []);

  const startImport = useCallback(() => {
    setPending(null);
    setPhase('import');
  }, []);

  const cancelOnboarding = useCallback(() => {
    setPending(null);
    setPhase('welcome');
  }, []);

  const confirmBackupViewed = useCallback(() => {
    if (pending && !pending.imported) {
      setPhase('verify');
    }
  }, [pending]);

  const completeVerification = useCallback(() => {
    if (pending) {
      setPhase('set-pin');
    }
  }, [pending]);

  const importMnemonic = useCallback(async (phrase: string) => {
    const normalized = normalizeMnemonic(phrase);
    if (!isValidMnemonic(normalized)) {
      throw new Error('That recovery phrase is not valid BIP39.');
    }
    const address = await deriveAddress(normalized);
    setPending({
      mnemonic: normalized,
      address,
      imported: true,
    });
    setPhase('set-pin');
  }, []);

  const persistSession = useCallback(async (next: Session) => {
    // Warm the BIP39 seed cache while the securing spinner is up, so later
    // sends and signatures do not re-run PBKDF2 on the JS thread.
    if (next.mnemonic) {
      await walletFromMnemonic(next.mnemonic);
    }
    setSession(next);
    setWalletKind(next.kind);
    setPending(null);
    setPhase('unlocked');
  }, []);

  const notePinFailure = useCallback(async () => {
    const next = nextPinLockState(settingsRef.current.pinFailCount);
    await patchSettings(next);
    setPinBackoffMs(remainingLockMs(next.pinLockUntil));
  }, [patchSettings]);

  const notePinSuccess = useCallback(async () => {
    if (settingsRef.current.pinFailCount || settingsRef.current.pinLockUntil) {
      await patchSettings(clearedPinLockState());
    }
    setPinBackoffMs(0);
  }, [patchSettings]);

  const assertPinAvailable = useCallback(() => {
    const wait = remainingLockMs(settingsRef.current.pinLockUntil);
    if (wait > 0) {
      setPinBackoffMs(wait);
      return false;
    }
    return true;
  }, []);

  /** Run an OS biometric prompt (or gated keychain read) with the auto-lock guard held. */
  const guarded = useCallback(<T,>(run: () => Promise<T>, onError: T) => withBiometricPrompt<T>(promptGuardRef.current, run, onError), []);

  const startPasskeyCreate = useCallback(
    async (pin?: string) => {
      const record = await guarded(
        () =>
          createPasskeyAccount({
            store: nativePasskeyStore,
            prompt: 'Create your BoreDefi passkey',
            pin,
            preferWebAuthn: true,
          }),
        null,
      );
      if (!record) {
        throw new Error('Passkey creation was cancelled.');
      }
      setPasskeyAccount(record);
      await persistSettings({
        ...settingsRef.current,
        walletKind: 'passkey',
        backupCompleted: true,
        biometricsEnabled: true,
      });
      logger.info('Passkey smart wallet ready', { address: record.address });
      await persistSession({
        kind: 'passkey',
        mnemonic: null,
        address: record.address,
        dek: null,
      });
    },
    [guarded, persistSession, persistSettings],
  );

  /** Store the vault key behind OS biometrics. Android shows the system prompt here. False if cancelled/unavailable. */
  const storeGatedDek = useCallback(
    async (dek: Uint8Array, prompt: string) =>
      guarded(async () => {
        if (!dek.length) return false;
        if (Platform.OS === 'ios') {
          // iOS creates the gated item without a prompt; ask first so turning it on proves who is holding the phone.
          if (!(await authenticateBiometrics(prompt))) return false;
        }
        await saveBiometricDek(dek, prompt);
        return true;
      }, false),
    [guarded],
  );

  const turnOffBiometrics = useCallback(async () => {
    await clearBiometricDek();
    await patchSettings({ biometricsEnabled: false, biometricGated: false });
  }, [patchSettings]);

  /** After a good PIN: keep biometric unlock on by re-storing a gated copy when the vault changed or none exists. */
  const refreshGatedDek = useCallback(
    async (result: Extract<UnlockResult, { status: 'ok' }>) => {
      if (!settingsRef.current.biometricsEnabled) return;
      if (settingsRef.current.biometricGated && result.migratedFrom === null) return;
      const ok = await storeGatedDek(result.opened.dek, 'Keep biometric unlock on');
      if (ok) await patchSettings({ biometricGated: true });
      else await turnOffBiometrics();
    },
    [patchSettings, storeGatedDek, turnOffBiometrics],
  );

  /** The only PIN check: open the vault (scrypt + device keys). Applies lockout. Migrates old vaults. */
  const openWithPin = useCallback(
    async (pin: string): Promise<UnlockResult> => {
      if (!assertPinAvailable()) return { status: 'wrong-pin' };
      if (!isValidPin(pin)) {
        await notePinFailure();
        return { status: 'wrong-pin' };
      }
      const result = await unlockWithPinCore(store, pin, {
        onMigrationError: (error) =>
          logger.warn('Vault upgrade failed; old vault kept', { message: error instanceof Error ? error.message : 'unknown' }),
      });
      if (result.status === 'wrong-pin') await notePinFailure();
      if (result.status === 'ok') {
        await notePinSuccess();
        if (result.migratedFrom !== null) logger.info('Vault upgraded to v4', { from: result.migratedFrom });
      }
      return result;
    },
    [assertPinAvailable, notePinFailure, notePinSuccess],
  );

  const finalizeSetup = useCallback(
    async (pin: string, enableBiometrics: boolean) => {
      if (!pending) {
        throw new Error('No wallet in progress');
      }
      if (!isValidPin(pin)) {
        throw new Error('PIN must be 6 digits');
      }
      const sealed = await createVault(store, pending.mnemonic, pending.address, pin);
      const bio = enableBiometrics && biometricsReady ? await storeGatedDek(sealed.dek, 'Turn on biometric unlock') : false;
      const nextSettings: SettingsRecord = {
        ...settingsRef.current,
        biometricsEnabled: bio,
        biometricGated: bio,
        backupCompleted: true,
        ...clearedPinLockState(),
      };
      await persistSettings({ ...nextSettings, walletKind: 'classic' });
      logger.info('Wallet created locally', { address: pending.address });
      await persistSession({
        kind: 'classic',
        mnemonic: pending.mnemonic,
        address: pending.address,
        dek: sealed.dek,
      });
    },
    [biometricsReady, pending, persistSession, persistSettings, storeGatedDek],
  );

  const unlockWithPin = useCallback(
    async (pin: string) => {
      const result = await openWithPin(pin);
      if (result.status === 'device-keys-missing') {
        throw new Error(DEVICE_KEYS_MISSING_MESSAGE);
      }
      if (result.status !== 'ok') {
        return false;
      }
      try {
        await refreshGatedDek(result);
      } catch (error) {
        // Biometric re-enrolment is best effort. It must never block a correct PIN.
        logger.warn('Biometric key refresh failed', { message: error instanceof Error ? error.message : 'unknown' });
      }
      await persistSession({
        kind: 'classic',
        mnemonic: result.opened.mnemonic,
        address: result.opened.address,
        dek: result.opened.dek.length ? result.opened.dek : null,
      });
      return true;
    },
    [openWithPin, persistSession, refreshGatedDek],
  );

  const runBiometric = useCallback(
    async (prompt: string): Promise<BiometricResult> => {
      if (!settingsRef.current.biometricsEnabled) return { status: 'unavailable' };
      const r = await guarded(() => unlockWithBiometricsCore(store, prompt), { status: 'cancelled' } as BiometricResult);
      if (r.status === 'unavailable') await turnOffBiometrics();
      if (r.status === 'needs-pin') await patchSettings({ biometricGated: false });
      return r;
    },
    [guarded, patchSettings, turnOffBiometrics],
  );

  const unlockWithBiometrics = useCallback(async (): Promise<BiometricUnlockResult> => {
    try {
      const r = await runBiometric('Unlock BoreDefi Wallet');
      if (r.status !== 'ok') return r.status;
      await persistSession({
        kind: 'classic',
        mnemonic: r.opened.mnemonic,
        address: r.opened.address,
        dek: r.opened.dek,
      });
      return 'ok';
    } catch {
      return 'cancelled';
    }
  }, [persistSession, runBiometric]);

  const setSelectedChain = useCallback(
    async (chainId: ChainId) => {
      await patchSettings({ selectedChainId: chainId });
    },
    [patchSettings],
  );

  const saveCustomNetwork = useCallback(
    async (input: CustomNetworkInput, editingId?: number) => {
      const current = await loadCustomNetworks();
      const checked = validateCustomNetworkInput(input, {
        existingIds: current.map((item) => item.id),
        editingId,
      });
      if (!checked.ok) {
        throw new Error(checked.reason);
      }
      const verified = await verifyRpcChainId(checked.record.rpcUrl, checked.record.id);
      if (!verified.ok) {
        throw new Error(verified.reason);
      }
      const nextRecords = editingId && editingId !== checked.record.id
        ? addCustomNetwork(removeCustomNetwork(current, editingId), checked.record)
        : addCustomNetwork(current, checked.record);
      const saved = await saveCustomNetworks(nextRecords);
      resetRpcProviders(checked.record.id);
      if (editingId && editingId !== checked.record.id) {
        resetRpcProviders(editingId);
      }
      setCustomNetworks(saved);
    },
    [],
  );

  const deleteCustomNetwork = useCallback(
    async (chainId: number) => {
      const current = await loadCustomNetworks();
      const saved = await saveCustomNetworks(removeCustomNetwork(current, chainId));
      resetRpcProviders(chainId);
      setCustomNetworks(saved);
      const remainingTokens = (await loadCustomTokens()).filter((item) => item.chainId !== chainId);
      setCustomTokens(await saveCustomTokens(remainingTokens));
      if (settingsRef.current.selectedChainId === chainId) {
        await patchSettings({ selectedChainId: DEFAULT_CHAIN_ID });
      }
    },
    [patchSettings],
  );

  const importCustomToken = useCallback(async (chainId: number, address: string) => {
    const metadata = await readErc20Metadata(address, async (to, data) => {
      const result = await readWithFallback(chainId, (provider) => provider.call({ to, data }));
      return String(result);
    });
    if (!metadata.ok) {
      throw new Error(metadata.reason);
    }
    const { getAddress } = await import('ethers');
    const record: CustomTokenRecord = {
      chainId,
      address: getAddress(address),
      symbol: metadata.symbol,
      name: metadata.name,
      decimals: metadata.decimals,
    };
    const current = await loadCustomTokens();
    const builtin = builtinTokensForChain(chainId).map((item) => item.address);
    const saved = await saveCustomTokens(addCustomToken(current, record, builtin));
    setCustomTokens(saved);
    return record;
  }, []);

  const deleteCustomToken = useCallback(async (chainId: number, address: string) => {
    const current = await loadCustomTokens();
    const saved = await saveCustomTokens(removeCustomToken(current, chainId, address));
    setCustomTokens(saved);
  }, []);

  const setBiometricsEnabled = useCallback(
    async (enabled: boolean) => {
      if (!enabled) {
        await turnOffBiometrics();
        return;
      }
      const dek = session?.dek;
      if (!dek || !dek.length) {
        return;
      }
      const ok = await storeGatedDek(dek, 'Turn on biometric unlock');
      if (ok) {
        await patchSettings({ biometricsEnabled: true, biometricGated: true });
      }
    },
    [patchSettings, session?.dek, storeGatedDek, turnOffBiometrics],
  );

  const setAutoLock = useCallback(
    async (mode: AutoLockMode) => {
      await patchSettings({ autoLock: mode });
    },
    [patchSettings],
  );

  const setAppearance = useCallback(
    async (mode: AppearanceMode) => {
      await patchSettings({ appearance: mode });
    },
    [patchSettings],
  );

  const setHideBalances = useCallback(
    async (hidden: boolean) => {
      await patchSettings({ hideBalances: hidden });
    },
    [patchSettings],
  );

  const changePin = useCallback(
    async (oldPin: string, newPin: string) => {
      if (!isValidPin(newPin) || !assertPinAvailable()) {
        return false;
      }
      let result: UnlockResult;
      try {
        result = await changePinCore(store, oldPin, newPin);
      } catch (error) {
        logger.warn('PIN change failed; old PIN still works', { message: error instanceof Error ? error.message : 'unknown' });
        return false;
      }
      if (result.status !== 'ok') {
        if (result.status === 'wrong-pin') await notePinFailure();
        return false;
      }
      await notePinSuccess();
      // Same vault key as before, so a gated biometric copy stays valid; refresh only if the vault was migrated.
      await refreshGatedDek(result).catch(() => undefined);
      if (session) {
        setSession({ ...session, dek: result.opened.dek });
      }
      return true;
    },
    [assertPinAvailable, notePinFailure, notePinSuccess, refreshGatedDek, session],
  );

  const createSplitBackupFiles = useCallback(
    async (pin: string, holders: HolderInput[]) => {
      const result = await openWithPin(pin);
      if (result.status !== 'ok') {
        return null;
      }
      // v2 backup: the file holds only the phrase encrypted under a fresh key that exists only as the shares.
      const made = await createSplitBackupV2({ mnemonic: result.opened.mnemonic, address: result.opened.address }, holders, 2);
      await saveSplitBackupAt(Date.now(), 2);
      logger.info('Split backup created', { holders: holders.length, format: 2 });
      return { backup: JSON.stringify(made.backup), shares: made.shares.map((x) => JSON.stringify(x)) };
    },
    [openWithPin],
  );

  const revealMnemonic = useCallback(
    async (pin: string) => {
      const result = await openWithPin(pin);
      return result.status === 'ok' ? result.opened.mnemonic : null;
    },
    [openWithPin],
  );

  const revealWithBiometrics = useCallback(async () => {
    const r = await runBiometric('Reveal recovery phrase');
    return r.status === 'ok' ? r.opened.mnemonic : null;
  }, [runBiometric]);

  const resetWallet = useCallback(
    async (pin: string) => {
      if (settingsRef.current.walletKind === 'passkey' || walletKind === 'passkey') {
        try {
          await authenticatePasskey({
            store: nativePasskeyStore,
            challenge: new Uint8Array(32),
            prompt: 'Confirm deleting this Passkey Smart Wallet',
            pin: pin || undefined,
          });
        } catch {
          return false;
        }
      } else {
        const result = await openWithPin(pin);
        // A vault whose device keys are gone can never be opened again, so it can be reset without the PIN.
        if (result.status !== 'ok' && result.status !== 'device-keys-missing') {
          return false;
        }
      }
      await clearAllWalletData();
      clearSolanaKeyCache();
      resetRpcProviders();
      setCustomNetworks([]);
      setCustomTokens([]);
      setSession(null);
      setPending(null);
      setPasskeyAccount(null);
      setWalletKind(null);
      await persistSettings({
        ...defaultSettings,
        selectedChainId: DEFAULT_CHAIN_ID,
      });
      setPhase('welcome');
      return true;
    },
    [openWithPin, persistSettings, walletKind],
  );

  const reauthenticate = useCallback(
    async ({ pin, reason }: { pin?: string; reason: string }) => {
      if (!session) {
        return false;
      }
      if (session.kind === 'passkey') {
        try {
          await authenticatePasskey({
            store: nativePasskeyStore,
            challenge: new Uint8Array(32),
            prompt: reason,
            pin,
          });
          return true;
        } catch {
          return false;
        }
      }
      if (pin !== undefined) {
        return (await openWithPin(pin)).status === 'ok';
      }
      // Device-level check: the OS biometric prompt must release the gated vault key, and that key must open the vault.
      return (await runBiometric(reason)).status === 'ok';
    },
    [openWithPin, runBiometric, session],
  );

  const unlockWithPasskey = useCallback(
    async (pin?: string) => {
      const account = (await nativePasskeyStore.loadAccount()) ?? passkeyAccount;
      if (!account) {
        return false;
      }
      try {
        const assertion = await guarded(
          () =>
            authenticatePasskey({
              store: nativePasskeyStore,
              challenge: new Uint8Array(32),
              prompt: 'Unlock BoreDefi Wallet',
              pin,
            }),
          null,
        );
        if (!assertion) {
          return false;
        }
        setPasskeyAccount(account);
        await persistSession({
          kind: 'passkey',
          mnemonic: null,
          address: account.address,
          dek: null,
        });
        return true;
      } catch {
        return false;
      }
    },
    [guarded, passkeyAccount, persistSession],
  );

  const addPasskeyBackup = useCallback(async () => {
    const next = await guarded(
      () => addBackupPasskey({ store: nativePasskeyStore, prompt: 'Add a backup BoreDefi passkey' }),
      null,
    );
    if (!next) {
      throw new Error('Backup passkey was cancelled.');
    }
    setPasskeyAccount(next);
  }, [guarded]);

  const refreshPasskeyDeployment = useCallback(async () => {
    const account = passkeyAccount ?? (await nativePasskeyStore.loadAccount());
    if (!account) {
      return null;
    }
    const deployed = await isAccountDeployed(account.address, settingsRef.current.selectedChainId);
    const next = { ...account, deployed };
    await nativePasskeyStore.saveAccount(next);
    setPasskeyAccount(next);
    return deployed;
  }, [passkeyAccount]);

  const switchToClassicWallet = useCallback(async () => {
    const vaultExists = await hasPersistedWallet();
    const vault = await import('../wallet/storage').then((m) => m.loadStoredVault());
    if (vault) {
      await patchSettings({ walletKind: 'classic' });
      setWalletKind('classic');
      lock();
      setPhase('locked');
      return;
    }
    void vaultExists;
    setSession(null);
    setPhase('welcome');
  }, [lock, patchSettings]);

  const switchToPasskeyWallet = useCallback(async () => {
    const account = await nativePasskeyStore.loadAccount();
    if (!account) {
      throw new Error('No Passkey Smart Wallet is stored on this device.');
    }
    await patchSettings({ walletKind: 'passkey' });
    setPasskeyAccount(account);
    setWalletKind('passkey');
    lock();
    setPhase('locked');
  }, [lock, patchSettings]);

  const value = useMemo<WalletContextValue>(
    () => ({
      phase,
      pending,
      session,
      settings,
      address: session?.address ?? pending?.address ?? null,
      solanaAddress: session ? solanaAddress : null,
      selectedChain: tryGetChain(settings.selectedChainId) ?? getChain(DEFAULT_CHAIN_ID),
      customNetworks,
      customTokens,
      biometricsReady,
      pinBackoffMs,
      walletKind,
      passkeyAccount,
      startCreate,
      startClassicChoice,
      startPasskeyCreate,
      startImport,
      cancelOnboarding,
      confirmBackupViewed,
      completeVerification,
      importMnemonic,
      finalizeSetup,
      unlockWithPin,
      unlockWithBiometrics,
      lock,
      setSelectedChain,
      saveCustomNetwork,
      deleteCustomNetwork,
      importCustomToken,
      deleteCustomToken,
      setBiometricsEnabled,
      setAutoLock,
      setAppearance,
      setHideBalances,
      changePin,
      createSplitBackupFiles,
      revealMnemonic,
      revealWithBiometrics,
      resetWallet,
      reauthenticate,
      unlockWithPasskey,
      addPasskeyBackup,
      refreshPasskeyDeployment,
      switchToClassicWallet,
      switchToPasskeyWallet,
    }),
    [
      reauthenticate,
      biometricsReady,
      cancelOnboarding,
      changePin,
      createSplitBackupFiles,
      completeVerification,
      confirmBackupViewed,
      finalizeSetup,
      importMnemonic,
      lock,
      pending,
      phase,
      pinBackoffMs,
      resetWallet,
      revealMnemonic,
      revealWithBiometrics,
      session,
      setAppearance,
      setAutoLock,
      setBiometricsEnabled,
      setHideBalances,
      setSelectedChain,
      saveCustomNetwork,
      deleteCustomNetwork,
      importCustomToken,
      deleteCustomToken,
      customNetworks,
      customTokens,
      settings,
      solanaAddress,
      startCreate,
      startClassicChoice,
      startPasskeyCreate,
      startImport,
      unlockWithBiometrics,
      unlockWithPasskey,
      unlockWithPin,
      walletKind,
      passkeyAccount,
      addPasskeyBackup,
      refreshPasskeyDeployment,
      switchToClassicWallet,
      switchToPasskeyWallet,
    ],
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function useWallet(): WalletContextValue {
  const value = useContext(WalletContext);
  if (!value) {
    throw new Error('useWallet must be used inside WalletProvider');
  }
  return value;
}
