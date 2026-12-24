import { useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';

import { Button } from '../components/Button';
import { ErrorBanner } from '../components/ErrorBanner';
import { Screen } from '../components/Screen';
import { WarningBanner } from '../components/WarningBanner';
import { useTheme, useThemedStyles, type Theme } from '../context/ThemeContext';
import { useWallet } from '../context/WalletContext';

function tokenImportStyles({ colors, card, field, spacing, type }: Theme) {
  return {
    card: { ...card, gap: spacing.sm },
    label: type.label,
    input: field,
    help: type.meta,
    name: { color: colors.text, fontWeight: '700' as const },
  };
}

export function TokenImportScreen() {
  const { colors } = useTheme();
  const styles = useThemedStyles(tokenImportStyles);
  const navigation = useNavigation();
  const { selectedChain, customTokens, importCustomToken, deleteCustomToken } = useWallet();
  const [address, setAddress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const imported = customTokens.filter((item) => item.chainId === selectedChain.id);

  const save = async () => {
    setError(null);
    setBusy(true);
    try {
      await importCustomToken(selectedChain.id, address.trim());
      setAddress('');
      navigation.goBack();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not import that token.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title="Import token" subtitle={selectedChain.name}>
      <WarningBanner
        title="Paste the token contract"
        lines={[
          'BoreDefi reads symbol, name, and decimals from the contract on this network.',
          'Importing a token does not buy it, claim it, or approve it.',
        ]}
      />
      <ErrorBanner message={error} />
      <Text style={styles.label}>Token contract</Text>
      <TextInput
        value={address}
        onChangeText={setAddress}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="0x…"
        placeholderTextColor={colors.muted}
        style={styles.input}
      />
      <Button label="Import token" loading={busy} onPress={() => void save()} />
      <Text style={styles.label}>Imported on {selectedChain.name}</Text>
      {imported.length === 0 ? (
        <Text style={styles.help}>No custom tokens on this network.</Text>
      ) : (
        imported.map((token) => (
          <View key={`${token.chainId}-${token.address}`} style={styles.card}>
            <Text style={styles.name}>
              {token.symbol} · {token.name}
            </Text>
            <Text style={styles.help}>{token.address}</Text>
            <Button
              label="Remove"
              variant="ghost"
              onPress={() => {
                void deleteCustomToken(token.chainId, token.address).catch((err) => {
                  setError(err instanceof Error ? err.message : 'Could not remove that token.');
                });
              }}
            />
          </View>
        ))
      )}
    </Screen>
  );
}
