import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';

import { Button } from '../components/Button';
import { ErrorBanner } from '../components/ErrorBanner';
import { Screen } from '../components/Screen';
import { SmartWalletBadge } from '../components/SmartWalletBadge';
import { useThemedStyles, type Theme } from '../context/ThemeContext';
import { useWallet } from '../context/WalletContext';
import type { MainNavigation } from '../navigation';
import { readAaConfig } from '../wallet/passkey/config';
import { shortenAddress } from '../wallet/format';

function stylesFor({ colors, type, card, spacing }: Theme) {
  return {
    card: { ...card, gap: spacing.sm },
    label: { color: colors.text, fontWeight: '700' as const },
    meta: type.meta,
    note: type.subtitle,
  };
}

export function PasskeySmartWalletScreen() {
  const styles = useThemedStyles(stylesFor);
  const navigation = useNavigation<MainNavigation>();
  const {
    session,
    passkeyAccount,
    addPasskeyBackup,
    refreshPasskeyDeployment,
    switchToClassicWallet,
    startPasskeyCreate,
  } = useWallet();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const config = readAaConfig();

  useFocusEffect(
    useCallback(() => {
      void refreshPasskeyDeployment();
    }, [refreshPasskeyDeployment]),
  );

  const addBackup = async () => {
    setBusy(true);
    setError(null);
    try {
      await addPasskeyBackup();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add a backup passkey.');
    } finally {
      setBusy(false);
    }
  };

  if (!passkeyAccount && session?.kind !== 'passkey') {
    return (
      <Screen title="Passkey & Smart Wallet" subtitle="No passkey wallet on this device">
        <Text style={styles.note}>
          Create a Passkey Smart Wallet with Face ID or fingerprint. Classic self-custody stays available from onboarding.
        </Text>
        <Button
          label="Quick Start with Passkey (No Seed Phrase)"
          loading={busy}
          onPress={() => {
            setBusy(true);
            startPasskeyCreate()
              .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Could not create a passkey wallet.'))
              .finally(() => setBusy(false));
          }}
        />
        <ErrorBanner message={error} />
      </Screen>
    );
  }

  const owner = passkeyAccount?.owners[0];
  return (
    <Screen title="Passkey & Smart Wallet" subtitle={session ? shortenAddress(session.address) : undefined}>
      <SmartWalletBadge deployed={passkeyAccount?.deployed ?? null} />
      <View style={styles.card}>
        <Text style={styles.label}>Smart account</Text>
        <Text style={styles.meta}>{passkeyAccount?.address ?? session?.address}</Text>
        <Text style={styles.meta}>
          {passkeyAccount?.deployed
            ? 'This account is deployed on the selected network.'
            : 'Counterfactual address: funds can be received before a UserOperation deploys the account.'}
        </Text>
      </View>
      <View style={styles.card}>
        <Text style={styles.label}>Passkey credential</Text>
        <Text style={styles.meta}>Kind: {owner?.kind === 'webauthn' ? 'WebAuthn / FIDO2' : 'Device P-256 (OS biometric fallback)'}</Text>
        <Text style={styles.meta}>RP ID: {passkeyAccount?.rpId}</Text>
        <Text style={styles.meta}>Credential: {owner ? shortenAddress(owner.credentialId) : '—'}</Text>
        <Text style={styles.meta}>Owners: {passkeyAccount?.owners.length ?? 0}</Text>
        {passkeyAccount?.owners.slice(1).map((item) => (
          <Text key={item.credentialId} style={styles.meta}>
            Backup · {item.label} · {shortenAddress(item.credentialId)}
          </Text>
        ))}
      </View>
      <View style={styles.card}>
        <Text style={styles.label}>Bundler</Text>
        <Text style={styles.meta}>
          {config.bundlerConfigured
            ? 'Bundler URL is configured. UserOperations can be submitted after you confirm.'
            : 'No bundler URL is set (EXPO_PUBLIC_AA_BUNDLER_URL). The wallet still derives the address and signs locally.'}
        </Text>
        <Text style={styles.meta}>
          {config.paymasterConfigured ? 'Paymaster sponsorship is configured.' : 'No paymaster URL. The smart account pays its own gas when a bundler is set.'}
        </Text>
      </View>
      <ErrorBanner message={error} />
      <Button label="Add backup passkey / recovery signer" onPress={addBackup} loading={busy} />
      <Button
        label="Switch or create classic self-custody wallet"
        variant="secondary"
        onPress={() => {
          void switchToClassicWallet().then(() => navigation.navigate('Tabs', { screen: 'Settings' }));
        }}
      />
    </Screen>
  );
}
