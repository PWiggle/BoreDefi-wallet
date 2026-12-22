import { useEffect, useRef, useState } from 'react';
import { AppState, Text } from 'react-native';

import { Button } from '../components/Button';
import { CoverScreen } from '../components/CoverScreen';
import { ErrorBanner } from '../components/ErrorBanner';
import { PinPad } from '../components/PinPad';
import { SecuringWallet } from '../components/SecuringWallet';
import { Screen } from '../components/Screen';
import { useThemedStyles, type Theme } from '../context/ThemeContext';
import { useWallet } from '../context/WalletContext';
import { isValidPin } from '../wallet/pin';
import { createOnce } from '../wallet/prompt-guard';

/** One automatic biometric prompt per cold start; after that only the "Use biometrics" button (PR #14 fix). */
const autoBiometricPrompt = createOnce();

function unlockStyles({ type }: Theme) {
  return {
    hint: {
      ...type.subtitle,
      textAlign: 'center' as const,
    },
    wait: {
      ...type.subtitle,
      textAlign: 'center' as const,
    },
  };
}

export function UnlockScreen() {
  const styles = useThemedStyles(unlockStyles);
  const { unlockWithPin, unlockWithBiometrics, unlockWithPasskey, settings, pinBackoffMs, walletKind } = useWallet();
  const [stage, setStage] = useState<'cover' | 'pin'>('cover');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitted = useRef(false);

  const tryBiometrics = async () => {
    setError(null);
    if (walletKind === 'passkey') {
      const ok = await unlockWithPasskey();
      if (!ok) {
        setError('Passkey unlock was cancelled or failed. Try Face ID / fingerprint again.');
      }
      return;
    }
    let result: Awaited<ReturnType<typeof unlockWithBiometrics>> = 'cancelled';
    try {
      result = await unlockWithBiometrics();
    } catch {
      result = 'cancelled';
    }
    if (result === 'cancelled') {
      setError('Biometric unlock was cancelled or failed. Use your PIN to decrypt the vault.');
    } else if (result === 'needs-pin') {
      setError('Enter your PIN once to finish a security upgrade. Biometric unlock works again after that.');
    } else if (result === 'unavailable') {
      setError('Biometric unlock is off for this wallet. Use your PIN, then turn it back on in Settings.');
    }
  };

  useEffect(() => {
    if (stage !== 'pin' || AppState.currentState !== 'active') {
      return;
    }
    if (walletKind !== 'passkey' && !settings.biometricsEnabled) {
      return;
    }
    if (!autoBiometricPrompt.take()) {
      return;
    }
    tryBiometrics();
    // Prompt once when the PIN pad is shown — never from the cover.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  useEffect(() => {
    if (stage !== 'pin' || !isValidPin(pin) || submitted.current || pinBackoffMs > 0) {
      return;
    }
    submitted.current = true;
    setBusy(true);
    setTimeout(() => {
      unlockWithPin(pin)
        .then((ok) => {
          if (!ok) {
            setError('Incorrect PIN.');
            setPin('');
          }
        })
        .catch((e: unknown) => {
          // A thrown error must not leave six dots on the pad with nothing happening.
          setError(e instanceof Error && e.message ? e.message : 'Could not unlock. Try your PIN again.');
          setPin('');
        })
        .finally(() => {
          submitted.current = false;
          setBusy(false);
        });
    }, 50);
  }, [pin, pinBackoffMs, stage, unlockWithPin]);

  if (stage === 'cover') {
    return (
      <CoverScreen
        footer={<Button label="Unlock" onPress={() => setStage('pin')} />}
      />
    );
  }

  return (
    <Screen
      title="Unlock"
      subtitle="BoreDefi Wallet"
      scroll={false}
      footer={<Button label="Back" variant="ghost" onPress={() => setStage('cover')} />}
    >
      <Text style={styles.hint}>
        {walletKind === 'passkey'
          ? 'Unlock this Passkey Smart Wallet with Face ID, fingerprint, or your passkey.'
          : 'Enter your PIN to decrypt keys into memory on this device.'}
      </Text>
      {pinBackoffMs > 0 ? (
        <Text style={styles.wait}>Too many attempts. Wait {Math.ceil(pinBackoffMs / 1000)}s.</Text>
      ) : null}
      <ErrorBanner message={error} />
      {busy ? <SecuringWallet /> : null}
      {walletKind === 'passkey' ? (
        <Button label="Unlock with passkey" onPress={tryBiometrics} />
      ) : (
        <>
          <PinPad value={pin} onChange={setPin} disabled={busy || pinBackoffMs > 0} />
          {settings.biometricsEnabled ? (
            <Button label="Use biometrics" variant="secondary" onPress={tryBiometrics} />
          ) : null}
        </>
      )}
    </Screen>
  );
}
