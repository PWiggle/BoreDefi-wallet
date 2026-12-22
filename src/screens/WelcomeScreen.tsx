import { useRef, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';

import { Button } from '../components/Button';
import { CoverScreen } from '../components/CoverScreen';
import { useThemedStyles, type Theme } from '../context/ThemeContext';
import { useWallet } from '../context/WalletContext';
import { COVER_FOOTER_TEXT } from '../theme';

function welcomeStyles({ spacing, type }: Theme) {
  return {
    hint: {
      ...type.subtitle,
      color: COVER_FOOTER_TEXT,
      textAlign: 'center' as const,
    },
    hintHidden: {
      opacity: 0,
    },
    creating: {
      alignItems: 'center' as const,
      bottom: 0,
      flexDirection: 'row' as const,
      gap: spacing.sm,
      justifyContent: 'center' as const,
      left: 0,
      position: 'absolute' as const,
      right: 0,
      top: 0,
    },
    creatingLabel: {
      ...type.subtitle,
      color: COVER_FOOTER_TEXT,
      fontWeight: '700' as const,
    },
    error: {
      ...type.subtitle,
      color: '#FFB4B4',
      textAlign: 'center' as const,
    },
  };
}

export function WelcomeScreen() {
  const styles = useThemedStyles(welcomeStyles);
  const { startCreate, startImport, startPasskeyCreate } = useWallet();
  const [creating, setCreating] = useState(false);
  const [path, setPath] = useState<'choose' | 'classic'>('choose');
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  const createClassic = () => {
    if (started.current) {
      return;
    }
    started.current = true;
    setCreating(true);
    setTimeout(() => {
      startCreate().catch(() => {
        started.current = false;
        setCreating(false);
      });
    }, 50);
  };

  const createPasskey = () => {
    if (started.current) {
      return;
    }
    started.current = true;
    setCreating(true);
    setError(null);
    setTimeout(() => {
      startPasskeyCreate()
        .catch((err: unknown) => {
          started.current = false;
          setCreating(false);
          setError(err instanceof Error ? err.message : 'Could not create a passkey wallet.');
        });
    }, 50);
  };

  return (
    <CoverScreen
      statusBarHidden
      footer={
        <>
          <View>
            <Text style={[styles.hint, creating ? styles.hintHidden : null]}>
              {path === 'choose'
                ? 'Quantum-ready multi-chain wallet. Passkey Smart Wallet keeps no seed phrase on this screen. Classic self-custody keeps the 12-word vault.'
                : 'Non-custodial wallet. Your recovery phrase stays on this device.'}
            </Text>
            {creating ? (
              <View style={styles.creating} accessibilityLiveRegion="polite">
                <ActivityIndicator color={COVER_FOOTER_TEXT} />
                <Text style={styles.creatingLabel}>
                  {path === 'choose' ? 'Creating passkey wallet…' : 'Creating wallet…'}
                </Text>
              </View>
            ) : null}
          </View>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          {path === 'choose' ? (
            <>
              <Button
                label="Quick Start with Passkey (No Seed Phrase)"
                onPress={createPasskey}
                loading={creating}
              />
              <Button
                label="Classic Self-Custody / Import Wallet"
                variant="secondary"
                onPress={() => setPath('classic')}
                disabled={creating}
              />
            </>
          ) : (
            <>
              <Button label="Create new wallet" onPress={createClassic} loading={creating} />
              <Button label="Import recovery phrase" variant="secondary" onPress={startImport} disabled={creating} />
              <Button label="Back" variant="ghost" onPress={() => setPath('choose')} disabled={creating} />
            </>
          )}
        </>
      }
    />
  );
}
